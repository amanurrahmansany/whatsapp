"""List WhatsApp groups or send a message to selected groups via the gateway.

Usage:
  python examples/send_group_message.py --list
  python examples/send_group_message.py --match "OneSky" --message "আজ রাত ২টায় রক্ষণাবেক্ষণের কাজ চলবে।"
  python examples/send_group_message.py --group-id 120363012345678901@g.us --message "Notice text"
"""

from __future__ import annotations

import argparse
import os
import sys

from onesky_client import GatewayError, OneSkyWhatsAppClient


def main() -> int:
    parser = argparse.ArgumentParser(description="List or message selected WhatsApp groups")
    parser.add_argument("--api-url", default=os.environ.get("WA_API_URL", "http://127.0.0.1:3847"))
    parser.add_argument("--api-key", default=os.environ.get("WA_API_KEY", ""))
    parser.add_argument("--list", action="store_true", help="List all available groups and exit")
    parser.add_argument("--group-id", action="append", default=[], help="Target group JID or ID (repeatable)")
    parser.add_argument("--match", action="append", default=[], help="Select groups whose name contains text (repeatable)")
    parser.add_argument("--message", default="", help="Message text to send to selected groups")
    args = parser.parse_args()

    client = OneSkyWhatsAppClient(base_url=args.api_url, api_key=args.api_key or None)

    try:
        if args.list or args.match:
            groups_resp = client.list_groups()
            groups = groups_resp.get("groups", [])
        else:
            groups = []

        if args.list:
            if not groups:
                print("No groups found.")
                return 0
            for idx, g in enumerate(groups, start=1):
                tag = " [Admins Only]" if g.get("announce") else ""
                print(f"{idx}. {g.get('subject')} ({g.get('size', 0)} members){tag}\n   ID: {g.get('id')}")
            return 0

        target_ids = list(args.group_id)
        for pattern in args.match:
            needle = pattern.lower()
            for g in groups:
                if needle in (g.get("subject") or "").lower():
                    target_ids.append(g["id"])

        target_ids = list(dict.fromkeys(target_ids))
        if not target_ids:
            print("No target groups selected. Use --list, --group-id, or --match.", file=sys.stderr)
            return 1
        if not args.message.strip():
            print("--message is required when sending to groups.", file=sys.stderr)
            return 1

        res = client.send_to_groups(target_ids, args.message.strip())
        print(f"Queued message to {res.get('count')} group(s). batchId={res.get('batchId')}")
        return 0
    except GatewayError as exc:
        print(f"Gateway error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
