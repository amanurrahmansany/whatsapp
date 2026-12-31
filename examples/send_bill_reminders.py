"""Send OneSky ISP monthly internet bill reminders from a CSV file.

Usage:
  python examples/send_bill_reminders.py --csv examples/customers.sample.csv --dry-run
  python examples/send_bill_reminders.py --csv examples/customers.sample.csv --send
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from pathlib import Path

from onesky_client import GatewayError, OneSkyWhatsAppClient


def format_reminder_message(row: dict[str, str]) -> str:
    """Build a polite OneSky ISP bill reminder in Bengali."""
    name = row.get("name", "গ্রাহক").strip()
    customer_id = row.get("customer_id", "").strip()
    package = row.get("package", "ইন্টারনেট").strip()
    amount = row.get("amount", "").strip()
    due_date = row.get("due_date", "").strip()

    return (
        f"আসসালামু আলাইকুম {name},\n"
        f"ওয়ানস্কাই (OneSky) ইন্টারনেট সার্ভিসের পক্ষ থেকে শুভেচ্ছা।\n\n"
        f"আপনার মাসিক ইন্টারনেট বিল বকেয়া রয়েছে:\n"
        f"• কাস্টমার আইডি: {customer_id}\n"
        f"• প্যাকেজ: {package}\n"
        f"• বিলের পরিমাণ: {amount} টাকা\n"
        f"• শেষ তারিখ: {due_date}\n\n"
        f"নিরবচ্ছিন্ন ইন্টারনেট সেবা চালু রাখতে অনুগ্রহ করে নির্ধারিত সময়ের মধ্যে বিল পরিশোধ করুন। ধন্যবাদ।"
    )


def load_unpaid_customers(csv_path: Path) -> list[dict[str, str]]:
    """Read CSV rows whose status is unpaid/due."""
    due_rows: list[dict[str, str]] = []
    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            status = (row.get("status") or "").strip().lower()
            phone = (row.get("phone") or "").strip()
            if status in {"unpaid", "due", "pending"} and phone:
                due_rows.append(row)
    return due_rows


def main() -> int:
    parser = argparse.ArgumentParser(description="OneSky ISP WhatsApp Bill Reminder Sender")
    parser.add_argument(
        "--csv",
        type=Path,
        default=Path(__file__).with_name("customers.sample.csv"),
        help="Path to customer CSV file",
    )
    parser.add_argument(
        "--api-url",
        default=os.environ.get("WA_API_URL", "http://127.0.0.1:3847"),
        help="Base URL of the WhatsApp gateway",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("WA_API_KEY", ""),
        help="Optional API key matching API_KEY in .env",
    )
    parser.add_argument(
        "--send",
        action="store_true",
        help="Actually enqueue messages via the gateway (without --send, runs in preview mode)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview generated messages without sending (default when --send is omitted)",
    )
    args = parser.parse_args()

    if not args.csv.exists():
        print(f"CSV file not found: {args.csv}", file=sys.stderr)
        return 1

    customers = load_unpaid_customers(args.csv)
    if not customers:
        print("No unpaid/due customers found in CSV.")
        return 0

    payload = [
        {
            "phone": row["phone"].strip(),
            "message": format_reminder_message(row),
            "metadata": {
                "customerId": row.get("customer_id", "").strip(),
                "name": row.get("name", "").strip(),
                "type": "bill_reminder",
            },
        }
        for row in customers
    ]

    if not args.send or args.dry_run:
        print(f"[DRY RUN] Prepared {len(payload)} bill reminder(s):\n")
        for idx, item in enumerate(payload, start=1):
            print(f"--- #{idx} -> {item['phone']} ({item['metadata']['customerId']}) ---")
            print(item["message"])
            print()
        print("Run again with --send when your WhatsApp gateway is connected.")
        return 0

    client = OneSkyWhatsAppClient(base_url=args.api_url, api_key=args.api_key or None)
    try:
        status = client.status()
        if status.get("connection", {}).get("status") != "connected":
            print(
                f"Gateway is not connected yet (state={status.get('connection', {}).get('status')}). "
                f"Open {args.api_url} and scan the QR code first.",
                file=sys.stderr,
            )
            return 2

        result = client.send_bulk(payload)
        print(f"Queued {result.get('count')} reminder(s). batchId={result.get('batchId')}")
        return 0
    except GatewayError as exc:
        print(f"Gateway error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
