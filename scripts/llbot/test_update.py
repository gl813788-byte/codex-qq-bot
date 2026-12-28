import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import update as u


class UpdateTests(unittest.TestCase):
    def test_stable_only_no_downgrade(self):
        self.assertEqual(u.plan({"a": "1.2.3"}, {"a": "1.2.10"}), ["a"])
        self.assertFalse(u.plan({"a": "1.3.2"}, {"a": "1.2.9"}))
        for version in ("2.0.0", "1.3.0-rc.1", "../1.3.0"):
            with self.assertRaises(u.Problem):
                u.plan({"a": "1.2.3"}, {"a": version})
        self.assertFalse(u.satisfies("1.2.0", "^1.3.0"))
        self.assertTrue(u.satisfies("1.3.3", "^1.3.0"))

    def test_no_stop_while_busy(self):
        q = dict(active=0, pending=0, buffered=0, closed=False)
        qq = dict(activeGenerations=0, pendingReplies=0, replySteering=dict(scheduled=0))
        m = dict(agent=dict(queue=q), qq=qq, oneBot=dict(ok=True, platform=dict(active="llbot")), channels=dict(qq=True))
        self.assertTrue(u.idle(m))
        for obj, key in ((q, "active"), (q, "pending"), (q, "buffered"), (qq, "activeGenerations"),
                         (qq, "pendingReplies"), (qq["replySteering"], "scheduled")):
            obj[key] = 1
            self.assertFalse(u.idle(m))
            obj[key] = 0
        m["oneBot"]["ok"] = False
        self.assertFalse(u.idle(m))

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.work = self.root / "release-fake"
        self.journal = self.root / "switch.json"
        self.files = [Path("LuckyLillia"), Path("LuckyLillia.sh"), u.PLUGINS / u.NT]
        for base, v in ((self.root, "old"), (self.work / "new", "new")):
            (base / u.PLUGINS / u.NT).mkdir(parents=True)
            (base / "LuckyLillia").write_text(v)
            (base / u.PLUGINS / u.NT / "version").write_text(v)
        (self.work / "new/LuckyLillia.sh").touch()
        self.userfile = self.root / u.CORE / "data/session"
        self.userfile.write_text("preserved")
        self.service = Mock()

    def test_rollback_on_failed_login(self):
        self.service.verify.side_effect = [False, True]
        with patch.object(u, "versions", return_value={}):
            self.assertEqual(u.install(self.root, self.work, self.files, self.service, "fixture", {}, self.journal), "rolled-back")
        self.check_old()
        self.assertFalse(self.journal.exists())
        self.assertEqual([c.args[0] for c in self.service.control.call_args_list], ["stop-llbot", "llbot"] * 2)

    def check_old(self):
        self.assertEqual((self.root / "LuckyLillia").read_text(), "old")
        self.assertEqual((self.root / u.PLUGINS / u.NT / "version").read_text(), "old")
        self.assertFalse((self.root / "LuckyLillia.sh").exists())
        self.assertEqual(self.userfile.read_text(), "preserved")

    def test_interrupted_switch(self):
        u.save(self.journal, dict(directory=self.work.name, files=list(map(str, self.files))))
        u.switch(self.root, self.work, self.files[:2])
        part = self.files[-1]
        (self.work / "old" / part).parent.mkdir(parents=True)
        (self.root / part).rename(self.work / "old" / part)
        u.recover(self.root, self.root, self.journal)
        u.undo(self.root, self.work, self.files)
        self.check_old()
        with self.assertRaises(u.Problem):
            u.undo(self.root, self.work, [u.CORE / "data/session"])

    def test_health_success_keeps_backup(self):
        self.service.verify.return_value = True
        self.assertEqual(u.install(self.root, self.work, self.files, self.service, "fixture", {}, self.journal), "updated")
        self.assertEqual((self.root / "LuckyLillia").read_text(), "new")
        self.assertEqual((self.work / "old/LuckyLillia").read_text(), "old")
        self.assertEqual(self.userfile.read_text(), "preserved")

    def test_disabled_and_cooldown_are_local(self):
        with patch.object(u, "release") as remote:
            for state in (dict(enabled=False), dict(enabled=True, checked=u.time.time())):
                self.assertEqual(u.execute("auto", self.root, self.service, self.root, state), "skip")
            remote.assert_not_called()

    def test_verify_before_unpack(self):
        with patch.object(u, "fetch", side_effect=lambda url, dest, limit: dest.write_bytes(b"invalid")):
            with self.assertRaisesRegex(u.Problem, "cli-integrity"):
                u.unpack_release(dict(browser_download_url="test", digest="wrong"), "9.2.2", self.work, self.root)
        self.check_old()

    @patch.object(u, "versions", return_value={"core": "9.1.0", u.NT: "1.2.0", u.OB: "1.2.0"})
    @patch.object(u, "launcher_version", return_value="2.1.9")
    @patch.object(u, "registry", return_value={"dist-tags": {"latest": "1.2.0"}})
    @patch.object(u, "release", return_value=("9.2.2", {}))
    @patch.object(u, "prepare", return_value=[])
    @patch.object(u, "room")
    @patch.object(u, "in_window")
    def test_auto_window_capacity_race_and_quarantine(self, window, room, prepare, *unused):
        state = {"enabled": True}

        def automatic():
            return u.execute("auto", self.root, self.service, self.root, state)

        window.return_value = False
        self.assertEqual(automatic(), "pending")
        window.return_value = True
        room.return_value = False
        self.assertEqual(automatic(), "deferred")
        prepare.assert_not_called()
        room.return_value = True
        self.service.ready.side_effect = [True, False]
        self.assertEqual(automatic(), "deferred")
        self.service.control.assert_not_called()
        self.service.ready.side_effect = None
        self.service.verify.side_effect = [False, True]
        self.assertEqual(automatic(), "rolled-back")
        self.service.control.reset_mock()
        self.assertEqual(automatic(), "deferred")
        self.assertEqual(state["reason"], "previously-failed")
        self.service.control.assert_not_called()

    def test_local_only(self):
        with self.assertRaises(u.Problem):
            u.Services(self.root, "http://example.org:3789", "3080", "/opt/ncc")


if __name__ == "__main__":
    unittest.main()
