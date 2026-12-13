"""Every route refuses foreign origins and rebound hosts, not only update routes."""
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("reviewer_guard", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

SAVED = {"baseUrl": "https://provider.example/v1", "model": "saved-model", "apiKey": "sk-saved-secret"}


class RequestGuardTests(unittest.TestCase):
    def setUp(self):
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.worker = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.worker.start()
        self.port = self.http.server_port
        self.base = f"http://127.0.0.1:{self.port}"

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.worker.join()

    def call(self, path, body=None, headers=None, host=None):
        request = urllib.request.Request(self.base + path, data=body, headers=headers or {})
        if host:
            request.add_header("Host", host)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.read()

    def test_cross_site_posts_are_refused_before_any_handler_runs(self):
        foreign = [
            {"Origin": "https://evil.example", "Content-Type": "text/plain"},
            {"Sec-Fetch-Site": "cross-site", "Content-Type": "application/json"},
            {"Sec-Fetch-Site": "same-site", "Content-Type": "application/json"},
            {"Origin": f"http://localhost:{self.port}", "Content-Type": "application/json"},
        ]
        with patch.object(server, "test_model_connection", side_effect=AssertionError("handler ran")) as handler:
            for headers in foreign:
                with self.subTest(headers=headers):
                    status, body = self.call("/api/model/test", b"{}", headers)
                    self.assertEqual(status, 403)
                    self.assertIn("error", json.loads(body))
            handler.assert_not_called()

    def test_rebound_host_cannot_read_local_data(self):
        with patch.object(server, "backup_archive", side_effect=AssertionError("data read")) as archive:
            status, body = self.call("/api/backup", host="attacker.example")
            self.assertEqual(status, 403)
            self.assertIn("127.0.0.1", json.loads(body)["error"])
            status, _ = self.call("/api/app", host=f"127.0.0.1:{self.port + 1}")
            self.assertEqual(status, 403)
            archive.assert_not_called()

    def test_own_page_requests_still_pass(self):
        same = f"http://127.0.0.1:{self.port}"
        status, body = self.call("/api/app")
        self.assertEqual((status, json.loads(body)["app"]), (200, "literature-reviewer"))
        status, body = self.call("/api/model/test", b"{}", {"Origin": same, "Sec-Fetch-Site": "same-origin",
                                                              "Content-Type": "application/json"})
        self.assertEqual((status, json.loads(body)["error"]), (400, "请先填写 API 地址和模型名称"))
        status, _ = self.call("/api/app", headers={"Sec-Fetch-Site": "none"})
        self.assertEqual(status, 200)

    def test_refused_posts_answer_even_when_their_body_was_never_read(self):
        # A socket closed with unread bytes resets the connection and the answer is lost.
        status, body = self.call("/api/update/check", b"{}" * 200000, {"Content-Type": "application/json"})
        self.assertEqual(status, 403)
        status, body = self.call("/api/no-such-route", json.dumps({"text": "y" * 5000}).encode(), {"Content-Type": "application/json"})
        self.assertEqual((status, json.loads(body)), (404, {"error": "接口不存在"}))
        # Here the handler has read the body before failing: nothing may wait for more bytes.
        status, body = self.call("/api/items/TEST/route", b'{"force": "yes"}', {"Content-Type": "application/json"})
        self.assertIn(status, (400, 424))
        self.assertTrue(json.loads(body)["error"])

    def test_update_routes_keep_their_token_check(self):
        status, _ = self.call("/api/update/check", b"{}", {"Origin": f"http://127.0.0.1:{self.port}",
                                                             "Content-Type": "application/json"})
        self.assertEqual(status, 403)


class SavedKeyBindingTests(unittest.TestCase):
    def probe(self, payload):
        seen = {}

        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *args): return False

        def urlopen(request, timeout):
            seen["url"], seen["authorization"] = request.full_url, request.get_header("Authorization")
            return Response(json.dumps({"data": [{"id": "x"}]}).encode())

        with patch.object(server, "saved_model_config", return_value=dict(SAVED)), patch.object(server.urllib.request, "urlopen", side_effect=urlopen):
            return server.test_model_connection({"model": "x", **payload}), seen

    def test_saved_key_is_only_sent_to_the_saved_address(self):
        _, same = self.probe({"baseUrl": "https://PROVIDER.example/v1/"})
        self.assertEqual(same["authorization"], "Bearer sk-saved-secret")
        for other in ("https://attacker.example/v1", "http://provider.example/v1"):
            with self.subTest(other=other):
                _, moved = self.probe({"baseUrl": other})
                self.assertIsNone(moved["authorization"])
        _, typed = self.probe({"baseUrl": "https://attacker.example/v1", "apiKey": "sk-typed"})
        self.assertEqual(typed["authorization"], "Bearer sk-typed")

    def test_changing_provider_requires_its_own_key(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = Path(directory) / "settings.json"
            with patch.object(server, "saved_model_config", return_value=dict(SAVED)), patch.object(server, "SETTINGS_PATH", settings):
                with self.assertRaisesRegex(ValueError, "另一个服务"):
                    server.save_model_config({"baseUrl": "https://attacker.example/v1", "model": "m"})
                self.assertFalse(settings.exists())
                server.save_model_config({"baseUrl": "https://provider.example/compatible/v1", "model": "m"})
                self.assertTrue(settings.with_name("model-key.bin").exists())


if __name__ == "__main__":
    unittest.main()
