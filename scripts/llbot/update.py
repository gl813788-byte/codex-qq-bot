"""Local ncc maintenance for LLBot on ARM64 glibc, Python 3.12+.

Only the release's program files and the two official plugin directories can
be exchanged. The bundled Node, operator plugins, configuration and account
state are never part of an installation or rollback.
"""
import base64
import datetime
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

GITHUB = "https://api.github.com/repos/LuckyLilliaDev/LuckyLilliaBot/releases/latest"
RELEASE = "https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/download/"
ASSET = "LuckyLillia-CLI-linux-arm64.zip"
CNB = "https://npm.cnb.cool/luckylillia/i/-/packages/"
SCOPE = "@luckylillia-dev/"
NT = "plugin-nt-protocol"
OB = "plugin-onebot11"
NATIVE = NT + "-linux-arm64-glibc"
CORE = Path("bin/llbot")
PLUGINS = CORE / "data/plugins/@luckylillia-dev"
EXTENSION = "luckylillia-plugin-codex-remote-contact"
PROGRAM = ("chunks", "default_config.json", "llbot-core.js", "llbot-core.js.map",
           "llbot-manager.js", "llbot-manager.js.map", "llbot.js", "llbot.js.map",
           "node_modules", "package.json", "webui", "更新日志.txt")
LAUNCHER = ("LuckyLillia", "LuckyLillia.sh", "更新日志.txt")


class Problem(Exception):
    """Only fixed diagnostics may go into the status file."""


def require(ok, reason):
    if not ok:
        raise Problem(reason)


def read(path):
    return json.loads(path.read_bytes())


def save(path, obj):
    tmp = path.with_suffix(".tmp")
    with tmp.open("w", encoding="utf8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def semver(value):
    require(re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)", value), "not-stable")
    return tuple(map(int, value.split(".")))


def plan(current, latest):
    changed = []
    for name in current:
        old, new = semver(current[name]), semver(latest[name])
        if new > old:
            require(old[0] == new[0] and (old[0] or old[1] == new[1]), "major-update")
            changed.append(name)
    return changed


def satisfies(version, requirement):
    if not requirement:
        return True
    if requirement.startswith("^"):
        lower = semver(requirement[1:])
        return semver(version)[0] == lower[0] and semver(version) >= lower
    return version == requirement


def run(args, *, cwd=None, timeout=60, env=None):
    return subprocess.run(args, cwd=cwd, check=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, env=env).stdout


def fetch(url, target=None, limit=4 << 20):
    args = ["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
            "--connect-timeout", "10", "--max-time", "90", "--retry", "1",
            "--max-filesize", str(limit)]
    if target:
        args.extend(["-o", str(target)])
    data = run([*args, url], timeout=190)
    if not target:
        return json.loads(data)


def registry(name):
    doc = fetch(CNB + SCOPE.rstrip("/") + "%2f" + name)
    require(doc["name"] == SCOPE + name, "wrong-package")
    return doc


def release():
    info = fetch(GITHUB)
    require(not info["draft"] and not info["prerelease"], "not-stable")
    version = info["tag_name"].removeprefix("v")
    semver(version)
    asset = next(a for a in info["assets"] if a["name"] == ASSET)
    require(asset["browser_download_url"] == RELEASE + "v" + version + "/" + ASSET, "unexpected-release")
    return version, asset


def unpack_plugin(doc, name, version, work, dest):
    package = doc["versions"][version]
    require(package["name"] == SCOPE + name and package["version"] == version, "wrong-package")
    dist = package["dist"]
    require(dist["tarball"].startswith(CNB + SCOPE + name + "/-/"), "unexpected-source")
    archive = work / (name + ".tgz")
    fetch(dist["tarball"], archive, 96 << 20)
    with archive.open("rb") as f:
        digest = base64.b64encode(hashlib.file_digest(f, "sha512").digest()).decode()
    require(dist["integrity"] == "sha512-" + digest, "plugin-integrity")
    dest.mkdir(parents=True)
    total = 0
    with tarfile.open(archive, "r:gz") as bundle:
        for item in bundle:
            total += item.size
            require(total < 256 << 20 and item.name.startswith("package/") and
                    (item.isfile() or item.isdir()), "unsafe-archive")
            item.name = item.name[8:]
            require(not item.name.startswith("/") and ".." not in Path(item.name).parts, "unsafe-archive")
            bundle.extract(item, dest, filter="data")
    manifest = read(dest / "package.json")
    require(manifest["name"] == package["name"] and manifest["version"] == version, "wrong-package")
    return manifest


def unpack_release(asset, version, work, stage):
    path = work / ASSET
    fetch(asset["browser_download_url"], path, 64 << 20)
    with path.open("rb") as f:
        require("sha256:" + hashlib.file_digest(f, "sha256").hexdigest() == asset["digest"], "cli-integrity")
    with zipfile.ZipFile(path) as archive:
        names = [n for n in archive.namelist() if re.fullmatch(r"bin/[a-zA-Z0-9_-]+", n)]
        require(len(names) == 1, "new-launcher-layout")
        total = 0
        for item in archive.infolist():
            if item.is_dir():
                continue
            name = "LuckyLillia" if item.filename == names[0] else item.filename
            rel = Path(name)
            total += item.file_size
            require(total < 256 << 20 and ".." not in rel.parts and
                    (name in LAUNCHER or (rel.is_relative_to(CORE) and rel.parts[2] in PROGRAM)),
                    "new-release-layout")
            dest = stage / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as src, dest.open("xb") as dst:
                shutil.copyfileobj(src, dst)
    for file in ("LuckyLillia", "LuckyLillia.sh"):
        (stage / file).chmod(0o755)
    require(read(stage / CORE / "package.json")["version"] == version, "wrong-core")
    require(all((stage / CORE / f).exists() for f in PROGRAM), "incomplete-core")


def launcher_version(root):
    return run([root / "LuckyLillia", "--version"], timeout=5).decode().strip().split()[-1]


def versions(root):
    return {name: read(root / path / "package.json")["version"] for name, path in
            (("core", CORE), (NT, PLUGINS / NT), (OB, PLUGINS / OB))}


def prepare(root, work, asset, docs, current, latest, changed):
    stage = work / "new"
    stage.mkdir()
    files = []
    if "core" in changed:
        unpack_release(asset, latest["core"], work, stage)
        cli = semver(launcher_version(stage))
        old = semver(launcher_version(root))
        require(cli >= old and cli[0] == old[0], "incompatible-launcher")
        files += [Path(f) for f in LAUNCHER] + [CORE / f for f in PROGRAM]
    core = (stage if "core" in changed else root) / CORE
    sdk = read(core / "node_modules/@luckylillia-dev/plugin-sdk/package.json")["version"]
    source = (core / "llbot-core.js").read_text()
    shared = json.loads(re.search(r"var SHARED_SPECIFIERS = (\[.*?\]);", source, re.S)[1])
    for name in (NT, OB):
        installed = root / PLUGINS / name
        old = read(installed / "package.json")
        target = stage / PLUGINS / name
        meta = old
        if name in changed:
            meta = unpack_plugin(docs[name], name, latest[name], work, target)
            require(meta["dependencies"] == old["dependencies"], "dependency-review")
            shutil.copytree(installed / "node_modules", target / "node_modules", symlinks=True,
                            ignore=shutil.ignore_patterns(NATIVE))
            if name == NT:
                require(meta["optionalDependencies"][SCOPE + NATIVE] == latest[NT], "native-version")
                unpack_plugin(registry(NATIVE), NATIVE, latest[NT], work, target / "node_modules" / SCOPE / NATIVE)
            files.append(PLUGINS / name)
        else:
            target = installed
        require(satisfies(sdk, meta["peerDependencies"].get(SCOPE + "plugin-sdk")), "sdk-mismatch")
        require(not any((target / "node_modules" / s).exists() for s in shared), "duplicate-shared")
        if name == OB:
            nt = latest[NT] if NT in changed else current[NT]
            require(satisfies(nt, meta["llbot"]["dependencies"][SCOPE + NT]), "nt-mismatch")
        run([root / CORE / "node", "--check", target / meta["main"]])
    native = (stage if NT in changed else root) / PLUGINS / NT
    run([root / CORE / "node", "-e", """
        const dir = require('./native/platform.cjs').resolveNativeRoot(process.cwd(),process.cwd()+'/native/production');
        const addon = require(dir+'/loader.cjs').loadNative(dir,{cacheDir:require('os').tmpdir()+'/lucky-lillia-node'});
        if (typeof addon.init !== 'function' || typeof addon.setAuthToken !== 'function') process.exit(1);
    """], cwd=native)
    return files


def queue_clear(m):
    q, qq = m["agent"]["queue"], m["qq"]
    return (not any(q[k] for k in ("active", "pending", "buffered", "closed")) and
            not qq["activeGenerations"] and not qq["pendingReplies"] and
            not qq["replySteering"]["scheduled"] and not m.get("media", {}).get("updates", {}).get("running"))


def idle(m):
    return (m["channels"]["qq"] and m["oneBot"]["ok"] and
            m["oneBot"]["platform"]["active"] == "llbot" and queue_clear(m))


def room():
    mem = {p[0]: int(p[1]) // 1024 for row in Path("/proc/meminfo").read_text().splitlines()
           if (p := row.split())[0] in ("MemAvailable:", "SwapFree:")}
    return (mem["MemAvailable:"] >= 3000 and mem["SwapFree:"] >= 1500 and
            sum(p.name.isdecimal() for p in Path("/proc").iterdir()) <= 21)


def api(port, path, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=6)
    try:
        conn.request("GET", "/api/" + path, headers=headers or {})
        response = conn.getresponse()
        require(response.status == 200, "local-api")
        return json.loads(response.read(2 << 20))
    finally:
        conn.close()


class Services:
    def __init__(self, root, hub, port, controller):
        match = re.fullmatch(r"http://127\.0\.0\.1:(\d+)/?", hub)
        require(match, "local-hub-required")
        self.hub, self.port, self.controller = int(match[1]), int(port), controller
        self.token = root / CORE / "data/webui_token.txt"

    def web(self, path):
        key = hashlib.sha256(self.token.read_bytes().strip()).hexdigest()
        return api(self.port, path, {"X-Webui-Token": key})["data"]

    def account(self):
        login = self.web("login-info")
        require(login["online"] and login["mode"] == "direct" and login["uin"], "not-online")
        return str(login["uin"])

    def ready(self, expected):
        if self.account() != expected:
            return False
        m = api(self.hub, "maintenance")
        return idle(m) and str(m["oneBot"]["selfId"]) == expected

    def control(self, action):
        run([self.controller, action], timeout=95, env={**os.environ, "NCC_LLBOT_SWITCHING": "1"})

    def verify(self, expected, target):
        for _ in range(24):
            time.sleep(2)
            try:
                if self.account() != expected:
                    return False
                active = {p["name"]: p["version"] for p in self.web("plugins") if p["state"] == "active"}
                if EXTENSION not in active or any(active.get(SCOPE + k) != target[k] for k in (NT, OB)):
                    continue
                m = api(self.hub, "maintenance?force=1")
                if (m["oneBot"]["ok"] and str(m["oneBot"]["selfId"]) == expected and m["channels"]["qq"]):
                    return True
            except (OSError, ValueError, KeyError, Problem, http.client.HTTPException):
                continue
        return False


def switch(root, work, files):
    for path in files:
        live, backup = root / path, work / "old" / path
        backup.parent.mkdir(parents=True, exist_ok=True)
        if live.exists():
            live.rename(backup)
        (work / "new" / path).rename(live)


def undo(root, work, files):
    # Idempotent even if interrupted between two renames. Never delete an
    # existing tree. Files absent before the upgrade go back to staging.
    allowed = {Path(f) for f in LAUNCHER} | {CORE / f for f in PROGRAM} | {PLUGINS / NT, PLUGINS / OB}
    require(set(files) <= allowed, "invalid-journal")
    for path in reversed(files):
        live, new, backup = root / path, work / "new" / path, work / "old" / path
        if not new.exists() and live.exists():
            live.rename(new)
        if backup.exists():
            backup.rename(live)


def install(root, work, files, service, account, target, journal):
    manifest = dict(directory=work.name, files=[str(p) for p in files], target=target)
    save(journal, manifest)
    try:
        service.control("stop-llbot")
        switch(root, work, files)
        service.control("llbot")
        require(service.verify(account, target), "health-check")
    except BaseException:
        service.control("stop-llbot")
        undo(root, work, files)
        service.control("llbot")
        journal.unlink()
        require(service.verify(account, versions(root)), "rollback-health")
        return "rolled-back"
    journal.unlink()
    return "updated"


def recover(root, folder, journal):
    data = read(journal)
    require(re.fullmatch(r"release-[a-zA-Z0-9_-]+", data["directory"]), "invalid-journal")
    work = folder / data["directory"]
    require(work.is_dir() and (work / "new").is_dir(), "missing-backup")
    undo(root, work, [Path(p) for p in data["files"]])
    journal.unlink()


def in_window():
    return 3 <= datetime.datetime.now().hour < 6


def execute(action, root, service, folder, state):
    auto = action == "auto"
    if auto:
        if not state["enabled"]:
            return "skip"
        recent = 0 <= time.time() - state.get("checked", 0) < 6 * 3600
        if recent and not (state.get("pending") and in_window()):
            return "skip"
        if 0 <= time.time() - state.get("errorAt", 0) < 3600:
            return "skip"
    current = versions(root)
    state["installed"] = current
    state["launcher"] = launcher_version(root)
    if action == "status":
        return state.get("outcome", "unchecked")
    if action in ("on", "off"):
        state["enabled"] = action == "on"
        return action
    core, asset = release()
    docs = {k: registry(k) for k in (NT, OB)}
    latest = {"core": core, **{k: docs[k]["dist-tags"]["latest"] for k in docs}}
    state.update(latest=latest, checked=int(time.time()), checkedAt=datetime.datetime.now().astimezone().isoformat(timespec="seconds"), pending=[])
    state.pop("errorAt", None)
    state.pop("reason", None)
    try:
        changed = plan(current, latest)
    except Problem as error:
        state["reason"] = str(error)
        return "incompatible"
    if not changed:
        return "current"
    state["pending"] = changed
    target = {k: latest[k] if k in changed else v for k, v in current.items()}
    if action == "check" or (auto and not in_window()):
        return "pending"
    if auto and state.get("quarantined") == target:
        state["reason"] = "previously-failed"
        return "deferred"
    if auto and not room():
        state["reason"] = "resources"
        return "deferred"
    account = service.account()
    if not service.ready(account):
        state["reason"] = "busy"
        return "deferred"
    require(shutil.disk_usage(root).free > 600 << 20, "low-disk")
    work = Path(tempfile.mkdtemp(prefix="release-", dir=folder))
    journal = folder / "switch.json"
    try:
        files = prepare(root, work, asset, docs, current, latest, changed)
        if ((auto and (not in_window() or not room())) or versions(root) != current or
                not service.ready(account)):
            state["reason"] = "no-longer-idle"
            return "deferred"
        result = install(root, work, files, service, account, target, journal)
        state["installed"] = versions(root)
        state["launcher"] = launcher_version(root)
        state["lastInstall"] = dict(outcome=result, at=datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
                                    before=current, target=target, backup=str(work / "old"))
        if result == "updated":
            state.pop("quarantined", None)
            state["pending"] = []
        else:
            state["quarantined"] = target
        return result
    finally:
        if not journal.exists():
            if not (work / "old").exists():
                shutil.rmtree(work)
            else:
                for p in work.iterdir():
                    if p.is_file() and p.suffix in (".tgz", ".zip"):
                        p.unlink()


def main(action, directory, hub, port, controller):
    os.umask(0o077)
    require(action in ("status", "on", "off", "check", "apply", "auto", "recover"), "unknown-command")
    root = Path(directory).resolve(strict=True)
    folder = root / "plugin-backups" / "ncc"
    folder.mkdir(parents=True, exist_ok=True)
    status, journal = folder / "status.json", folder / "switch.json"
    with (folder / "update.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('{"outcome":"busy"}')
            return int(action == "recover")
        state = read(status) if status.exists() else {"enabled": False}
        service = Services(root, hub, port, controller)
        try:
            if journal.exists():
                if action in ("auto", "recover"):
                    state["quarantined"] = read(journal)["target"]
                    if action == "auto":
                        m = api(service.hub, "maintenance")
                        if not queue_clear(m):
                            print('{"outcome":"deferred"}')
                            return 0
                        service.control("stop-llbot")
                    recover(root, folder, journal)
                    if action == "auto":
                        service.control("llbot")
                    result = "rolled-back"
                else:
                    raise Problem("interrupted-switch")
            elif action == "recover":
                return 0
            else:
                result = execute(action, root, service, folder, state)
        except Exception as error:
            result = "failed"
            state.update(reason=str(error) if isinstance(error, Problem) else type(error).__name__, errorAt=int(time.time()))
        if result != "skip" and action != "status":
            state["outcome"] = result
            save(status, state)
        print(json.dumps({"outcome": result} if action == "auto" else {**state, "outcome": result}, ensure_ascii=False))
        return int((result == "failed" and action != "status") or (result == "rolled-back" and action == "apply"))


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
