from pathlib import Path
import re

root = Path("supabase/migrations")

targets = {
    "payment_refunds table": (
        r"CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?"
        r"\s+public\.payment_refunds\b"
    ),
    "refund_audit_logs table": (
        r"CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?"
        r"\s+public\.refund_audit_logs\b"
    ),
    "status transition function": (
        r"CREATE\s+OR\s+REPLACE\s+FUNCTION"
        r"\s+public\.enforce_payment_refund_status_transition\b"
    ),
    "notification function": (
        r"CREATE\s+OR\s+REPLACE\s+FUNCTION"
        r"\s+public\.enqueue_booking_refund_notification\b"
    ),
    "refund audit insert statements": (
        r"INSERT\s+INTO\s+public\.refund_audit_logs\b"
    ),
}

if not root.exists():
    raise SystemExit(
        "ERROR: Run this from the TRAINR project root."
    )

files = sorted(root.glob("*.sql"))

if not files:
    raise SystemExit("ERROR: No SQL migration files found.")

print(f"Found {len(files)} SQL migration files.")

for label, pattern in targets.items():
    print("\n" + "=" * 90)
    print(label.upper())
    print("=" * 90)

    found = False

    for path in files:
        sql = path.read_text(errors="replace")

        for match in re.finditer(pattern, sql, re.IGNORECASE):
            found = True
            start = match.start()

            if "function" in label.lower():
                delimiter = re.search(
                    r"\$[A-Za-z_0-9]*\$",
                    sql[match.end():]
                )

                if not delimiter:
                    end = min(len(sql), start + 15000)
                else:
                    tag = delimiter.group(0)
                    body_start = match.end() + delimiter.end()
                    body_end = sql.find(tag, body_start)

                    if body_end == -1:
                        end = min(len(sql), start + 15000)
                    else:
                        semicolon = sql.find(
                            ";",
                            body_end + len(tag)
                        )
                        end = (
                            semicolon + 1
                            if semicolon != -1
                            else body_end + len(tag)
                        )
            else:
                semicolon = sql.find(";", start)
                end = (
                    semicolon + 1
                    if semicolon != -1
                    else min(len(sql), start + 10000)
                )

            print(f"\n--- {path.name} ---")
            print(sql[start:end].strip())

    if not found:
        print("No matching definition found.")

print("\nInspection complete. No files were changed.")
