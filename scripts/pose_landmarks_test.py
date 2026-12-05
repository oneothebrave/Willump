#!/usr/bin/env python3

import unittest

import numpy as np

from pose_landmarks import rgb565_to_rgb888


class Rgb565ConversionTest(unittest.TestCase):
    def test_converts_primary_colors_from_big_endian_rgb565(self) -> None:
        frame = bytes.fromhex("f800 07e0 001f ffff 0000")

        converted = rgb565_to_rgb888(frame, 5, 1)

        np.testing.assert_array_equal(
            converted,
            np.array(
                [[[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0]]],
                dtype=np.uint8,
            ),
        )

    def test_rejects_incomplete_frames(self) -> None:
        with self.assertRaisesRegex(ValueError, "expected 4 RGB565 bytes, got 3"):
            rgb565_to_rgb888(b"\x00\x00\x00", 2, 1)


if __name__ == "__main__":
    unittest.main()
