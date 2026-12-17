"""Every test run uses its own data folder, never the app's."""
import os, tempfile

os.environ["VOXEL_DATA"] = tempfile.mkdtemp(prefix="voxel-test-")
os.environ.pop("ELEVENLABS_API_KEY", None)
