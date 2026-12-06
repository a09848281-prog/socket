#!/usr/bin/env python3
"""20 static regression checks for GeoPilot 1.2.0."""
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HTML = (ROOT / "app/src/main/assets/index.html").read_text(encoding="utf-8")
SERVICE = (ROOT / "app/src/main/java/jp/geopilot/MockLocationService.kt").read_text(encoding="utf-8")
ACTIVITY = (ROOT / "app/src/main/java/jp/geopilot/MainActivity.kt").read_text(encoding="utf-8")
GRADLE = (ROOT / "app/build.gradle.kts").read_text(encoding="utf-8")

class GeoPilotV12Regression(unittest.TestCase):
    def test_01_japanese_ui(self): self.assertIn('<html lang="ja">', HTML)
    def test_02_white_theme(self): self.assertIn('--ink:#182230', HTML)
    def test_03_map_exists(self): self.assertIn('id="map"', HTML)
    def test_04_freehand_mode(self): self.assertIn("setMode('free')", HTML)
    def test_05_point_mode(self): self.assertIn("setMode('point')", HTML)
    def test_06_freehand_pointer_events(self): self.assertIn("pointerdown", HTML); self.assertIn("pointermove", HTML)
    def test_07_point_tap(self): self.assertIn("map.on('click'", HTML)
    def test_08_coordinate_validation(self): self.assertIn("p.lat>=-90&&p.lat<=90&&p.lon>=-180&&p.lon<=180", HTML)
    def test_09_route_point_cap(self): self.assertIn("MAX_POINTS=2500", HTML)
    def test_10_minimum_route_points(self): self.assertIn("route.length<2", HTML)
    def test_11_positive_speed(self): self.assertIn("speed<=0||speed>30", HTML)
    def test_12_distance_calculation(self): self.assertIn("map.distance", HTML)
    def test_13_reverse_route(self): self.assertIn("route.reverse()", HTML)
    def test_14_undo_route(self): self.assertIn("function undoRoute()", HTML)
    def test_15_clear_blocked_while_running(self): self.assertIn("移動を停止してから消去", HTML)
    def test_16_saved_route_limit(self): self.assertIn("slice(0,20)", HTML)
    def test_17_saved_route_validation(self): self.assertIn("r.points.every(validPoint)", HTML)
    def test_18_pause_resume_bridge(self): self.assertIn("pauseMock()", ACTIVITY); self.assertIn("resumeMock()", ACTIVITY)
    def test_19_service_pause_clock(self): self.assertIn("pausedDistanceMeters", SERVICE); self.assertIn("ACTION_RESUME", SERVICE)
    def test_20_endpoint_hold(self): self.assertIn('updateNotification("終点に到着しました。位置を保持しています。")', SERVICE); self.assertIn("finished = true", SERVICE)

    def test_inline_javascript_syntax(self):
        scripts = re.findall(r'<script>(.*?)</script>', HTML, re.S)
        self.assertTrue(scripts)
        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8") as f:
            f.write("\n".join(scripts)); f.flush()
            result = subprocess.run(["node", "--check", f.name], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_version(self):
        self.assertIn('versionCode = 3', GRADLE)
        self.assertIn('versionName = "1.2.0"', GRADLE)

if __name__ == "__main__":
    unittest.main(verbosity=2)
