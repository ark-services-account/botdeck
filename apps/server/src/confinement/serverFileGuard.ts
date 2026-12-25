// oxlint-disable effecttsgo/node-builtin-import -- Guards the functions of the Node module itself.
import type * as NodeFS from "node:fs";

/**
 * Stops the server from following a link a bot planted into the server's own files. The server
 * reads and writes many files in the bots' folders and is not confined itself.
 */

export interface ServerFileGuard {
  /** Whether a bot can change what is at this path, judged by the path as written. */
  readonly isBots: (path: string) => boolean;
  /** Whether this path, free of links, is one the server must not use on a bot's behalf. */
  readonly isKept: (realPath: string) => boolean;
}

type FileSystem = typeof NodeFS;
type Callback = (error: Error | null, ...rest: ReadonlyArray<unknown>) => void;
type AnyFunction = (...args: ReadonlyArray<unknown>) => unknown;

const refusal = (path: string) =>
  Object.assign(new Error(`EACCES: a link into the server's own files, '${path}'`), {
    code: "EACCES",
    errno: -13,
    path,
  });

const textPath = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString();
  return value instanceof URL && value.protocol === "file:"
    ? decodeURIComponent(value.pathname)
    : undefined;
};

/** Takes the parts it needs so that a test can guard a copy. */
export const guardServerFiles = (
  fs: FileSystem,
  { isBots, isKept }: ServerFileGuard,
  resolvePath: (...paths: ReadonlyArray<string>) => string,
) => {
  const target = fs as unknown as Record<string, AnyFunction>;
  const promises = fs.promises as unknown as Record<string, AnyFunction>;
  const realpath = fs.realpathSync.native;
  const { closeSync, close, readlinkSync } = fs;

  const real = (path: string, follow: boolean) => {
    const cut = path.lastIndexOf("/");
    try {
      const parent = realpath(path.slice(0, cut) || "/");
      if (!follow) return parent + path.slice(cut);
      try {
        return realpath(path);
      } catch {
        // Nothing there yet, or a link to something that is not there yet.
        const link = fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
        return link === true ? resolvePath(parent, readlinkSync(path)) : parent + path.slice(cut);
      }
    } catch {
      return undefined;
    }
  };
  /** The path as text when a bot could have a hand in it. */
  const suspect = (value: unknown) => {
    const text = textPath(value);
    if (text === undefined) return undefined;
    const path = resolvePath(text);
    return isBots(path) ? path : undefined;
  };
  const problem = (value: unknown, follow = true) => {
    const path = suspect(value);
    if (path === undefined) return undefined;
    const resolved = real(path, follow);
    return resolved !== undefined && isKept(resolved) ? refusal(path) : undefined;
  };
  /** A bot can swap a file for a link between the check and the open. */
  const openedProblem = (value: unknown, fd: number) => {
    const path = suspect(value);
    return path !== undefined && isKept(readlinkSync(`/proc/self/fd/${fd}`))
      ? refusal(path)
      : undefined;
  };

  /** `paths` counts the arguments that are paths; `follow` whether the call follows a final link. */
  const guard = (name: string, paths: number, follow: boolean) => {
    const check = (args: ReadonlyArray<unknown>) =>
      args
        .slice(0, paths)
        .map((path) => problem(path, follow))
        .find((error) => error !== undefined);
    const wrap = (
      holder: Record<string, AnyFunction>,
      key: string,
      fail: (error: Error, args: ReadonlyArray<unknown>) => unknown,
    ) => {
      const original = holder[key]!;
      holder[key] = function (this: unknown, ...args) {
        const error = check(args);
        return error === undefined ? original.apply(this, [...args]) : fail(error, args);
      };
    };
    wrap(target, name, (error, args) =>
      process.nextTick(args.findLast((arg) => typeof arg === "function") as Callback, error),
    );
    wrap(target, `${name}Sync`, (error) => {
      throw error;
    });
    wrap(promises, name, (error) => Promise.reject(error));
  };
  guard("open", 1, true);
  for (const name of ["writeFile", "appendFile", "truncate", "chmod", "utimes"])
    guard(name, 1, true);
  for (const name of ["copyFile", "cp"]) guard(name, 2, true);
  for (const name of ["rename", "link"]) guard(name, 2, false);
  for (const name of ["unlink", "rm", "rmdir", "mkdir"]) guard(name, 1, false);

  const open = target.open!;
  target.open = (...args) => {
    const done = args.at(-1) as Callback;
    return open(...args.slice(0, -1), (error: Error | null, fd: number) => {
      const found = error === null ? openedProblem(args[0], fd) : undefined;
      if (found === undefined) done(error, fd);
      else close(fd, () => done(found));
    });
  };
  const openSync = target.openSync!;
  target.openSync = (...args) => {
    const fd = openSync(...args) as number;
    const found = openedProblem(args[0], fd);
    if (found === undefined) return fd;
    closeSync(fd);
    throw found;
  };
  const openPromise = promises.open!;
  promises.open = async (...args) => {
    const handle = (await openPromise(...args)) as NodeFS.promises.FileHandle;
    const found = openedProblem(args[0], handle.fd);
    if (found === undefined) return handle;
    await handle.close();
    throw found;
  };

  // These open the file below JavaScript, so in the bots' folders they get a checked one.
  const flagOf = (options: unknown) =>
    (options as { flag?: string } | null | undefined)?.flag ?? "r";
  const readFile = target.readFile!;
  target.readFile = (...args) => {
    if (suspect(args[0]) === undefined) return readFile(...args);
    const done = args.at(-1) as Callback;
    const options = args.length > 2 ? args[1] : undefined;
    return target.open!(args[0], flagOf(options), (error: Error | null, fd: number) =>
      error === null
        ? readFile(fd, options, (failure: Error | null, data: unknown) =>
            close(fd, () => done(failure, data)),
          )
        : done(error),
    );
  };
  const readFileSync = target.readFileSync!;
  target.readFileSync = (path, options) => {
    if (suspect(path) === undefined) return readFileSync(path, options);
    const fd = target.openSync!(path, flagOf(options)) as number;
    try {
      return readFileSync(fd, options);
    } finally {
      closeSync(fd);
    }
  };
  const readFilePromise = promises.readFile!;
  promises.readFile = async (path, options) => {
    if (suspect(path) === undefined) return readFilePromise(path, options);
    const handle = (await promises.open!(path, flagOf(options))) as NodeFS.promises.FileHandle;
    try {
      return await readFilePromise(handle, options);
    } finally {
      await handle.close();
    }
  };
};
