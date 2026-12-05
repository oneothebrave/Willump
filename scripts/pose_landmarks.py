#!/usr/bin/env python3

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np


FRAME_WIDTH = 320
FRAME_HEIGHT = 240
FRAME_BYTES = FRAME_WIDTH * FRAME_HEIGHT * 2
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MODEL = PROJECT_ROOT / ".tmp/mediapipe/pose_landmarker_lite.task"


def rgb565_to_rgb888(frame: bytes, width: int, height: int) -> np.ndarray:
    expected_bytes = width * height * 2
    if len(frame) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} RGB565 bytes, got {len(frame)}")

    pixels = np.frombuffer(frame, dtype=">u2").reshape(height, width)
    red = (pixels >> 11) & 0x1F
    green = (pixels >> 5) & 0x3F
    blue = pixels & 0x1F
    return np.stack(
        (
            (red << 3) | (red >> 2),
            (green << 2) | (green >> 4),
            (blue << 3) | (blue >> 2),
        ),
        axis=-1,
    ).astype(np.uint8)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Extract selected MediaPipe pose landmarks from one 320x240 RGB565 frame."
    )
    parser.add_argument(
        "--frame",
        default="-",
        help="Raw RGB565 frame path, or - to read from stdin (default: -).",
    )
    parser.add_argument(
        "--model",
        type=Path,
        default=DEFAULT_MODEL,
        help=f"Pose Landmarker model path (default: {DEFAULT_MODEL}).",
    )
    args = parser.parse_args()

    if not args.model.is_file():
        parser.error(f"MediaPipe model not found: {args.model}")

    if args.frame == "-":
        frame = sys.stdin.buffer.read(FRAME_BYTES + 1)
    else:
        frame = Path(args.frame).read_bytes()
    rgb = rgb565_to_rgb888(frame, FRAME_WIDTH, FRAME_HEIGHT)

    os.environ.setdefault(
        "MPLCONFIGDIR", str(PROJECT_ROOT / ".tmp/mediapipe/matplotlib")
    )
    import mediapipe as mp
    from mediapipe.tasks import python
    from mediapipe.tasks.python import vision

    options = vision.PoseLandmarkerOptions(
        base_options=python.BaseOptions(model_asset_path=str(args.model)),
        running_mode=vision.RunningMode.IMAGE,
        num_poses=1,
        output_segmentation_masks=False,
    )
    image = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
    with vision.PoseLandmarker.create_from_options(options) as landmarker:
        result = landmarker.detect(image)

    selected_landmarks = {
        "nose": 0,
        "leftEye": 2,
        "rightEye": 5,
        "leftEar": 7,
        "rightEar": 8,
        "leftShoulder": 11,
        "rightShoulder": 12,
    }
    landmarks = {}
    if result.pose_landmarks:
        image_landmarks = result.pose_landmarks[0]
        world_landmarks = result.pose_world_landmarks[0]
        for name, index in selected_landmarks.items():
            image_landmark = image_landmarks[index]
            world_landmark = world_landmarks[index]
            landmarks[name] = {
                "image": {
                    "x": image_landmark.x,
                    "y": image_landmark.y,
                    "z": image_landmark.z,
                    "visibility": image_landmark.visibility,
                    "presence": image_landmark.presence,
                },
                "world": {
                    "x": world_landmark.x,
                    "y": world_landmark.y,
                    "z": world_landmark.z,
                    "visibility": world_landmark.visibility,
                    "presence": world_landmark.presence,
                },
            }

    print(
        json.dumps(
            {
                "poseDetected": bool(result.pose_landmarks),
                "frame": {
                    "width": FRAME_WIDTH,
                    "height": FRAME_HEIGHT,
                    "format": "rgb565",
                },
                "landmarks": landmarks,
            },
            separators=(",", ":"),
        )
    )


if __name__ == "__main__":
    main()
