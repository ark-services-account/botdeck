"""Usage: fetch-browser.py <PreviewBrowser.ts> <output directory>

Reads the pinned headless Chrome from the server source, checks its size and hash and unpacks it.
"""

import hashlib
import os
import platform
import re
import subprocess
import sys
import tempfile
import urllib.request

source_path, output = sys.argv[1:]
with open(source_path, encoding="utf-8") as file:
    source = file.read()
target = "linux-arm64" if platform.machine() == "aarch64" else "linux64"
version = re.search(r'export const VERSION = "([\d.]+)"', source)
pin = re.search(rf'"?{target}"?: \{{\s*bytes: ([\d_]+),\s*sha256: "([a-f0-9]{{64}})"', source)
if not version or not pin:
    raise SystemExit(f"No pinned browser for {target} in {source_path}")
version = version[1]

name = f"chrome-headless-shell-{target}"
url = f"https://storage.googleapis.com/chrome-for-testing-public/{version}/{target}/{name}.zip"
with urllib.request.urlopen(url, timeout=300) as response:
    archive = response.read()
digest = hashlib.sha256(archive).hexdigest()
if len(archive) != int(pin[1].replace("_", "")) or digest != pin[2]:
    raise SystemExit(f"The browser download does not match its pin ({digest})")

directory = os.path.join(output, target)
os.makedirs(directory)
with tempfile.NamedTemporaryFile(suffix=".zip") as file:
    file.write(archive)
    file.flush()
    subprocess.run(["unzip", "-q", file.name, "-d", directory], check=True)
os.rename(os.path.join(directory, name), os.path.join(directory, version))
subprocess.run(["chmod", "-R", "a+rX", output], check=True)
print(f"Unpacked headless Chrome {version} for {target}")
