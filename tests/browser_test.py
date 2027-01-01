"""Tests the app in Firefox without a window, against tests/bucket_server.mjs.

Run: python3 tests/browser_test.py
"""

import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import Select, WebDriverWait

os.environ["NO_PROXY"] = os.environ["no_proxy"] = "localhost,127.0.0.1"

PASSPHRASE = "invented passphrase for tests"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


class Device:
    """A Firefox profile, which stays when Firefox restarts."""

    def __init__(self, folder, address):
        self.profile = folder / "profile"
        self.downloads = folder / "downloads"
        self.profile.mkdir(parents=True)
        self.downloads.mkdir()
        self.address = address
        self.start()

    def start(self):
        options = webdriver.FirefoxOptions()
        options.add_argument("-headless")
        options.add_argument("-profile")
        options.add_argument(str(self.profile))
        options.binary_location = str(shutil.which("firefox"))
        options.set_preference("network.proxy.type", 0)
        options.set_preference("browser.download.folderList", 2)
        options.set_preference("browser.download.dir", str(self.downloads))
        options.set_preference("browser.download.useDownloadDir", True)
        service = webdriver.FirefoxService(str(shutil.which("geckodriver")))
        self.driver = webdriver.Firefox(options=options, service=service)
        self.driver.get(self.address)

    def find(self, element_id):
        return self.driver.find_element(By.ID, element_id)

    def wait(self, condition):
        return WebDriverWait(self.driver, 20).until(lambda driver: condition())

    def wait_for_text(self, element_id, text):
        try:
            self.wait(lambda: text in self.find(element_id).text)
        except Exception:
            actual = self.find(element_id).text
            raise AssertionError(f"{element_id} shows {actual!r}, not {text!r}")

    def open(self, route):
        self.driver.execute_script("location.hash = arguments[0]", route)
        view = route.split("/")[0].split("?")[0] or "submission"
        view = "submission" if view == "update" else view
        self.wait(lambda: self.find(f"{view}-view").is_displayed())
        time.sleep(0.3)

    def type(self, element_id, text):
        self.find(element_id).clear()
        self.find(element_id).send_keys(text)

    def set_up(self):
        self.wait(lambda: self.find("setup-view").is_displayed())
        for element_id, value in [
            ("bucket-name", "test-bucket"),
            ("key-id", "invented-key-id"),
            ("secret-key", "invented-secret-key"),
            ("passphrase", PASSPHRASE),
            ("passphrase-again", PASSPHRASE),
        ]:
            self.type(element_id, value)
        self.find("setup-button").click()
        self.wait_for_text("sync-status", "Synced.")

    def submit(self, text, expected):
        self.type("submission-text", text)
        self.find("submission-button").click()
        self.wait_for_text("submission-status", expected)

    def sync(self):
        self.driver.execute_script(
            "document.getElementById('sync-status').textContent = ''"
        )
        self.find("sync-button").click()
        self.wait_for_text("sync-status", "Synced.")

    def notes(self):
        rows = self.driver.find_elements(By.CSS_SELECTOR, "#viewer-rows tr")
        return [row.find_elements(By.TAG_NAME, "td")[1].text for row in rows]

    def problems(self):
        return self.driver.execute_script("return window.problems")


class BrowserTest(unittest.TestCase):
    def setUp(self):
        app_port, bucket_port = free_port(), free_port()
        self.server = subprocess.Popen(
            ["node", str(Path(__file__).parent / "bucket_server.mjs"),
             str(app_port), str(bucket_port)],
            stdout=subprocess.PIPE,
            text=True,
        )
        self.assertEqual(self.server.stdout.readline().strip(), "ready")
        self.address = f"http://localhost:{app_port}/"
        self.bucket = f"http://127.0.0.1:{bucket_port}"
        self.folder = tempfile.TemporaryDirectory()
        self.devices = []

    def tearDown(self):
        for device in self.devices:
            device.driver.quit()
        self.server.kill()
        self.server.communicate()
        self.folder.cleanup()

    def device(self, name):
        device = Device(Path(self.folder.name) / name, self.address)
        self.devices.append(device)
        return device

    def control(self, **change):
        opener.open(f"{self.bucket}/__control", data=json.dumps(change).encode())

    def state(self):
        return json.load(opener.open(f"{self.bucket}/__state"))

    def test_two_devices_offline_and_update(self):
        linux = self.device("linux")
        linux.set_up()
        phone = self.device("phone")
        phone.set_up()

        self.control(clearRequests=True)
        linux.submit("Invented secret note é 🙂", "Successfully submitted entry.")
        self.assertEqual(linux.find("submission-text").get_attribute("value"), "")
        uploads = [r for r in self.state()["requests"] if r.startswith("PUT")]
        self.assertEqual(len(uploads), 1)

        self.control(clearRequests=True)
        phone.sync()
        downloads = [r for r in self.state()["requests"] if r.startswith("GET changes/")]
        self.assertEqual(downloads, [uploads[0].replace("PUT", "GET")])

        phone.open("viewer")
        self.assertEqual(phone.notes(), ["Invented secret note é 🙂"])
        phone.driver.find_element(By.LINK_TEXT, "Update").click()
        phone.wait(lambda: phone.find("submission-button").text == "Update")
        phone.submit("Invented secret note, updated", "Successfully updated entry.")
        linux.sync()
        linux.open("viewer")
        self.assertEqual(linux.notes(), ["Invented secret note, updated"])

        # The bucket holds no readable text.
        for content in self.state()["objects"].values():
            self.assertNotIn("Invented", content)

        linux.open("export")
        Select(linux.find("format")).select_by_value("tsv")
        linux.driver.find_element(By.CSS_SELECTOR, "#export-form button").click()
        exported = linux.downloads / "diary.tsv"
        linux.wait(lambda: exported.exists() and exported.stat().st_size > 0)
        self.assertIn("\tInvented secret note, updated\r\n", exported.read_bytes().decode())

        records = Path(__file__).parent / "fixtures" / "entries.json"
        linux.find("import-file").send_keys(str(records))
        linux.find("import-button").click()
        linux.wait_for_text("submission-status", "Imported 6 entries.")
        linux.open("viewer?limit=3&offset=0")
        self.assertEqual(len(linux.notes()), 3)
        self.assertEqual(linux.find("total").text, "Total Notes: 7")
        linux.driver.find_element(By.LINK_TEXT, "Next").click()
        linux.wait(lambda: linux.driver.find_element(By.LINK_TEXT, "Prev"))
        self.assertEqual(linux.problems(), [])

        # Without a network: open after a restart, read, and keep a failed draft.
        self.control(offline=True)
        linux.driver.quit()
        linux.start()
        linux.open("viewer")
        self.assertEqual(linux.find("total").text, "Total Notes: 7")
        linux.open("submission")
        linux.submit("Invented offline draft", "Failed to submit entry.")
        linux.driver.quit()
        linux.start()
        linux.wait(
            lambda: linux.find("submission-text").get_attribute("value")
            == "Invented offline draft"
        )

        # A new version of the app.
        self.control(offline=False, version="2")
        # A WebDriver refresh skips the service worker, so open the page again.
        linux.driver.get("about:blank")
        linux.driver.get(self.address)
        linux.wait(lambda: linux.find("update-available").is_displayed())
        linux.driver.execute_script("window.beforeReload = true")
        linux.find("reload-button").click()
        linux.wait(
            lambda: linux.driver.execute_script("return !window.beforeReload")
        )
        linux.wait(
            lambda: linux.find("submission-text").get_attribute("value")
            == "Invented offline draft"
        )
        self.assertFalse(linux.find("update-available").is_displayed())
        self.assertEqual(
            linux.driver.execute_script("return caches.keys()"), ["diary-app-2"]
        )
        linux.find("submission-button").click()
        linux.wait_for_text("submission-status", "Successfully submitted entry.")

    def test_two_tabs(self):
        linux = self.device("linux")
        linux.set_up()
        first = linux.driver.current_window_handle
        linux.driver.switch_to.new_window("tab")
        linux.driver.get(self.address)
        linux.wait(lambda: linux.find("submission-view").is_displayed())
        linux.type("submission-text", "Invented from the second tab")
        linux.find("submission-button").click()
        linux.driver.switch_to.window(first)
        linux.submit("Invented from the first tab", "Successfully submitted entry.")
        linux.wait(
            lambda: len([n for n in self.state()["objects"] if n.startswith("changes/")])
            == 2
        )
        linux.open("viewer")
        linux.wait(lambda: len(linux.notes()) == 2)
        self.assertEqual(linux.problems(), [])


if __name__ == "__main__":
    unittest.main()
