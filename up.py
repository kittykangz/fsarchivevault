import discord
import json
import os
import re
from collections import defaultdict
from datetime import datetime

TOKEN = os.getenv('DISCORD_TOKEN')
CHANNEL_ID = 896067517901078589
SITE_URL = "https://kittykangz.github.io/fsarchivevault"

CURRENT_STATS_FILE = "stats.json"
PREVIOUS_STATS_FILE = "stats_last.json"
DIFF_FILE = "member_diffs.json"
CHANGELOG_FILE = "changelog.txt"             # adjust to wherever it lives
CHANGELOG_STATE_FILE = "last_changelog.txt"  # remembers the last entry posted
CL_DIR = r"Z:\fansite\ASSETS\CL"             # changelog images live in CL_DIR\<entry id>\file
MAX_GALLERY = 4        # Discord shows at most 4 images inside one embed card
MAX_ATTACHMENTS = 10   # Discord limit per message
SEND_EXTRA_IMAGES = False  # images beyond the first 4: send as their own message, or set False to skip

# "261208 – Title" or "261108 [A2O LITE] – Title"
ENTRY_RE = re.compile(r"^(\d{6})(?: \[([^\]]+)\])? [–-] (.+)$")
IMAGE_RE = re.compile(r"^!\[.*?\]\((.+?)\)\s*$")

intents = discord.Intents.default()
client = discord.Client(intents=intents)


def truncate(text, limit, suffix="\n…"):
    if len(text) <= limit:
        return text
    cut = text[: limit - len(suffix)]
    if "\n" in cut:
        cut = cut[: cut.rfind("\n")]
    return cut.rstrip() + suffix


def latest_changelog_entry(path):
    """Return the newest entry (first one in the file) as a dict, or None."""
    if not os.path.exists(path):
        return None

    with open(path, "r", encoding="utf-8") as f:
        lines = f.read().splitlines()

    entry = []
    for line in lines:
        if ENTRY_RE.match(line.strip()):
            if entry:
                break          # reached the next (older) entry
            entry.append(line.strip())
        elif entry:
            entry.append(line)

    if not entry:
        return None

    m = ENTRY_RE.match(entry[0])
    entry_id, tag, title = m.group(1), m.group(2), m.group(3)

    body, images = [], []
    for line in entry[1:]:
        img = IMAGE_RE.match(line.strip())
        if img:
            images.append(img.group(1))                         # e.g. 261208/after.webp
            continue
        line = re.sub(r"^#{1,6}\s+(.*)$", r"**\1**", line)      # ### Foo -> **Foo**
        body.append(line.rstrip())

    body_text = re.sub(r"\n{3,}", "\n\n", "\n".join(body)).strip()
    # blank line before each section heading for breathing room
    body_text = re.sub(r"\n(\*\*[^*\n]+\*\*)\n", r"\n\n\1\n", body_text)

    if tag:
        title = f"[{tag}] {title}"

    return {"id": entry_id, "title": title, "body": body_text, "images": images}


def collect_images(entry, size_limit):
    """Resolve the entry's linked images to files on disk -> [(attachment_name, path)]."""
    found, total = [], 0
    for i, rel in enumerate(entry.get("images", [])[:MAX_ATTACHMENTS]):
        path = os.path.join(CL_DIR, *rel.split("/"))
        if not os.path.isfile(path):
            print(f"Changelog image missing, skipped: {path}")
            continue
        size = os.path.getsize(path)
        if total + size > size_limit:
            print(f"Changelog image skipped (upload limit): {path}")
            continue
        total += size
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(rel))
        found.append((f"{i + 1}_{safe}", path))   # index prefix keeps names unique
    return found


def discord_time(raw):
    """'261208 20:49:07' -> Discord timestamp tags that render in each viewer's local time."""
    try:
        dt = datetime.strptime(raw, "%y%m%d %H:%M:%S")  # naive = this machine's local time
        ts = int(dt.timestamp())
        return f"<t:{ts}:f> (<t:{ts}:R>)"
    except (ValueError, TypeError):
        return str(raw)


def build_update_embeds(current, previous, entry=None, image_names=()):
    total = current.get("images", 0)
    new = total - previous.get("images", 0) if previous else 0
    last_updated = current.get("last_updated", "unknown")

    added = f"**+{new:,}** new images" if new > 0 else "No new images"
    lines = [
        f"{added} · **{total:,}** total",
        f"{discord_time(last_updated)}",
    ]

    footer = None
    if entry:
        lines.append("")
        lines.append(f"**{entry['title']}**")
        if entry["body"]:
            lines.append("")
            lines.append(entry["body"])
        footer = f"Changelog {entry['id']}"

    # No color set: Discord falls back to its neutral default bar.
    embed = discord.Embed(
        title="Archive updated",
        url=SITE_URL,
        description=truncate("\n".join(lines), 4000, "\n…and more on the site."),
    )
    if footer:
        embed.set_footer(text=footer)

    embeds = [embed]
    for i, name in enumerate(image_names[:MAX_GALLERY]):
        # Embeds that share a url are merged by Discord into one card with an image grid.
        card = embed if i == 0 else discord.Embed(url=SITE_URL)
        card.set_image(url=f"attachment://{name}")
        if i > 0:
            embeds.append(card)
    return embeds


def build_breakdown(diffs):
    """Wide monospace block, sent as plain message content (2000 char limit)."""
    if not diffs:
        return None

    grouped = defaultdict(list)
    for full_name, count in diffs.items():
        group, member = full_name.split("/", 1) if "/" in full_name else ("Other", full_name)
        grouped[group].append((member, count))

    sorted_groups = sorted(
        grouped.items(), key=lambda g: sum(c for _, c in g[1]), reverse=True
    )

    labels = [f"{g} (+{sum(c for _, c in m)})" for g, m in sorted_groups]
    width = max(len(l) for l in labels) + 1

    rows = []
    for label, (_, members) in zip(labels, sorted_groups):
        members = sorted(members, key=lambda x: x[1], reverse=True)
        rows.append(f"{label.ljust(width)}| " + ", ".join(f"{n} +{c}" for n, c in members))

    return "```\n" + truncate("\n".join(rows), 1900) + "\n```"


@client.event
async def on_ready():
    print(f"Logged in as {client.user}")

    try:
        with open(CURRENT_STATS_FILE, "r") as f:
            current = json.load(f)

        previous = {}
        if os.path.exists(PREVIOUS_STATS_FILE):
            with open(PREVIOUS_STATS_FILE, "r") as f:
                previous = json.load(f)

        diffs = {}
        if os.path.exists(DIFF_FILE):
            with open(DIFF_FILE, "r") as f:
                diffs = json.load(f)

        breakdown = build_breakdown(diffs)

        # Only attach the changelog if it's an entry we haven't posted yet
        entry, posted_id = latest_changelog_entry(CHANGELOG_FILE), None
        if entry:
            last_posted = None
            if os.path.exists(CHANGELOG_STATE_FILE):
                with open(CHANGELOG_STATE_FILE, "r") as f:
                    last_posted = f.read().strip()
            if entry["id"] == last_posted:
                entry = None
            else:
                posted_id = entry["id"]

        channel = client.get_channel(CHANNEL_ID) or await client.fetch_channel(CHANNEL_ID)

        size_limit = getattr(getattr(channel, "guild", None), "filesize_limit", 10 * 1024 * 1024)
        images = collect_images(entry, size_limit) if entry else []
        gallery, extras = images[:MAX_GALLERY], images[MAX_GALLERY:]
        embeds = build_update_embeds(current, previous, entry, [name for name, _ in gallery])
        files = [discord.File(path, filename=name) for name, path in gallery]

        await channel.send(embeds=embeds, files=files)
        if breakdown:
            await channel.send(breakdown)
        if extras and SEND_EXTRA_IMAGES:
            await channel.send(files=[discord.File(path, filename=name) for name, path in extras])

        if posted_id:
            with open(CHANGELOG_STATE_FILE, "w") as f:
                f.write(posted_id)

    except Exception as e:
        print(f"Error: {e}")

    await client.close()


if __name__ == "__main__":
    client.run(TOKEN)