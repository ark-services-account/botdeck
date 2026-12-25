// botdeck-confine: runs a command that can use only the files it is given.
//
//   botdeck-confine [--argv0 NAME] [--rw PATH]... [--ro PATH]... -- COMMAND [ARG]...
//   botdeck-confine --check
//
// The server starts every child through this program (apps/server/src/confinement). It needs no
// root and no capability: the kernel's Landlock lets a process give up rights for itself and for
// everything it starts. Whatever is not listed can be neither opened, changed nor listed. The
// child also cannot signal, trace or read the environment of any process outside its own family.
//
// It never runs the command with fewer limits than asked for. Exit codes follow the shell: 126
// when the limits or the command cannot be used, 127 when the command is missing.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/landlock.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

// Version 6 (Linux 6.12) is the first that also stops signals to processes outside the family.
#define NEEDED_ABI 6

#ifndef LANDLOCK_SCOPE_SIGNAL
#error "Build with the headers of Linux 6.12 or newer"
#endif

#define READ_RIGHTS \
  (LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
#define FILE_RIGHTS                                                                         \
  (LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE | \
   LANDLOCK_ACCESS_FS_TRUNCATE | LANDLOCK_ACCESS_FS_IOCTL_DEV)
#define ALL_RIGHTS ((LANDLOCK_ACCESS_FS_IOCTL_DEV << 1) - 1)

static void refuse(const char *what) {
  fprintf(stderr, "botdeck-confine: %s: %s\n", what, strerror(errno));
  exit(126);
}

static void allow(int rules, const char *path, __u64 rights) {
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) {
    // What does not exist needs no rule. Anything else would change what was asked for.
    if (errno == ENOENT || errno == ENOTDIR) return;
    refuse(path);
  }
  struct stat info;
  if (fstat(fd, &info)) refuse(path);
  if (!S_ISDIR(info.st_mode)) rights &= FILE_RIGHTS;
  struct landlock_path_beneath_attr rule = {.allowed_access = rights, .parent_fd = fd};
  if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &rule, 0)) refuse(path);
  close(fd);
}

int main(int argc, char **argv) {
  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 0) refuse("this kernel or container does not offer Landlock");
  if (abi < NEEDED_ABI) {
    fprintf(stderr, "botdeck-confine: Landlock version %ld is too old, Linux 6.12 is needed\n", abi);
    return 126;
  }

  struct landlock_ruleset_attr attributes = {
      .handled_access_fs = ALL_RIGHTS,
      .scoped = LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL,
  };
  int rules = syscall(SYS_landlock_create_ruleset, &attributes, sizeof attributes, 0);
  if (rules < 0) refuse("could not set up Landlock");

  int check = argc == 2 && !strcmp(argv[1], "--check");
  const char *name = NULL;
  int at = 1;
  if (!check) {
    for (; at < argc && strcmp(argv[at], "--"); at += 2) {
      if (at + 1 >= argc) break;
      if (!strcmp(argv[at], "--rw")) allow(rules, argv[at + 1], ALL_RIGHTS);
      else if (!strcmp(argv[at], "--ro")) allow(rules, argv[at + 1], READ_RIGHTS);
      else if (!strcmp(argv[at], "--argv0")) name = argv[at + 1];
      else break;
    }
    if (at + 1 >= argc || strcmp(argv[at], "--")) {
      fprintf(stderr, "usage: botdeck-confine [--argv0 NAME] [--rw PATH] [--ro PATH] -- COMMAND\n");
      return 126;
    }
  }

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) refuse("no_new_privs");
  if (syscall(SYS_landlock_restrict_self, rules, 0)) refuse("could not apply Landlock");
  close(rules);
  if (check) {
    printf("%ld\n", abi);
    return 0;
  }

  char *command = argv[at + 1];
  char **arguments = argv + at + 1;
  if (name) arguments[0] = (char *)name;
  execvp(command, arguments);
  int code = errno == ENOENT ? 127 : 126;
  fprintf(stderr, "botdeck-confine: %s: %s\n", command, strerror(errno));
  return code;
}
