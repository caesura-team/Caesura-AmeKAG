#!/usr/bin/env python3
"""Select one iOS minimum for SDL, OpenSSL and the player using the active SDK."""
import argparse
import json
from pathlib import Path
import re
import subprocess


def deployment_target(root: Path, sdk: str) -> str:
    settings = json.loads((root / "SDKSettings.json").read_text(encoding="utf-8"))
    value = settings["SupportedTargets"][sdk]["MinimumDeploymentTarget"]
    if not isinstance(value, str) or not re.fullmatch(r"\d+\.\d+", value):
        raise ValueError(f"Invalid deployment target in {sdk} SDK settings")
    # Keep the established minimum when the SDK still supports it.
    return max("14.0", value, key=lambda v: tuple(map(int, v.split("."))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdk", choices=("iphoneos", "iphonesimulator"))
    args = parser.parse_args()
    path = subprocess.check_output(["xcrun", "--sdk", args.sdk, "--show-sdk-path"], text=True)
    print(deployment_target(Path(path.strip()), args.sdk))
