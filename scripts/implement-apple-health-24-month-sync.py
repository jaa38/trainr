from pathlib import Path
from datetime import datetime
import shutil
import sys

ROOT = Path.cwd()

FILES = [
    "src/services/fitness-integrations/apple-health-workouts.ts",
    "src/services/fitness-integrations/apple-health-sync.ts",
    "src/services/fitness-integrations/apple-health-persistence.ts",
    "src/services/fitness-integrations/__tests__/apple-health-workouts.test.ts",
    "src/services/fitness-integrations/__tests__/apple-health-sync.test.ts",
    "src/services/fitness-integrations/__tests__/apple-health-persistence.test.ts",
]

missing = [name for name in FILES if not (ROOT / name).is_file()]

if missing:
    print("ERROR: These expected files were not found:")
    for name in missing:
        print(f"  - {name}")
    sys.exit(1)

backup_dir = ROOT / "backups" / (
    "apple-health-before-24-month-sync-"
    + datetime.now().strftime("%Y%m%d-%H%M%S")
)

for name in FILES:
    source = ROOT / name
    destination = backup_dir / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)

print(f"Backups created: {backup_dir}")
print()
print("All six target files exist.")
print("No source files have been modified yet.")
print()
print("Next: I will generate the verified patch against your actual")
print("source files, preserving the existing test and recovery behaviour.")
