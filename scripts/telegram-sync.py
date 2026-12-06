"""
Al-Maktabah Al-Athariyyah — Telegram Multi-Group + Google Drive Folder Auto-Sync

Works WITHOUT a Telegram Bot and WITHOUT group owner/admin permissions
(uses Telethon MTProto with your own Telegram account).

Supports:
  - Multiple Telegram groups/channels (comma-separated in TG_CHAT_NAME)
  - Individual Google Drive file links & Public Google Drive FOLDERS (recursive)
  - Direct Telegram PDF attachments (up to 2 GB via Telethon)
  - Incremental sync (--incremental) backed by Firestore metadata/telegramSync
    so local PC runs and GitHub Actions share state with minimal Firestore reads
  - Auto-publish (--auto-publish): inspects new Drive PDFs with PyMuPDF
    (pages, language, category, publisher, year, restricted) and adds directly
    to Firestore + bumps config/catalog.rev
  - Real-time listener (--watch): listens for new messages live on your PC
  - Session export (--export-session-string): exports StringSession for GitHub Actions

Usage:
  python scripts/telegram-sync.py --incremental --auto-publish --dry-run
  python scripts/telegram-sync.py --incremental --auto-publish
  python scripts/telegram-sync.py --watch --auto-publish
  python scripts/telegram-sync.py --export-session-string
"""

import argparse
import asyncio
import html as html_lib
import json
import os
import re
import ssl
import subprocess
import tempfile
import unicodedata
import urllib.request
from pathlib import Path

from telethon import TelegramClient, events
from telethon.sessions import StringSession
from telethon.tl.types import DocumentAttributeFilename

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS_DIR = Path(__file__).resolve().parent
ENV_FILE = REPO_ROOT / ".env.telegram"
SESSION_PATH = SCRIPTS_DIR / ".telegram-sync"
STATE_FILE = SCRIPTS_DIR / ".telegram-sync-state.json"
MISSING_FILE = SCRIPTS_DIR / ".telegram-missing.json"
DOWNLOAD_DIR = SCRIPTS_DIR / ".telegram-downloads"
FIRESTORE_HELPER = SCRIPTS_DIR / "firestore_helper.mjs"

DRIVE_FILE_RE = re.compile(
    r"https?://(?:drive\.google\.com/(?:file/d/|open\?id=|uc\?[^\s]*?id=)|drive\.usercontent\.google\.com/download\?[^\s]*?id=)([a-zA-Z0-9_-]{20,})"
)
DRIVE_FOLDER_RE = re.compile(
    r"https?://drive\.google\.com/drive/(?:u/\d+/)?folders/([a-zA-Z0-9_-]{20,})"
)

# Canonical publishers & copyright restriction flags (strictly matched from PDF text)
PUBLISHER_RULES = [
    (r"อัซซาบิกูน|ซาบิกูนการพิมพ์|as-?sabiqoon|assabiqoon", "สำนักพิมพ์อัซซาบิกูน", True),
    (r"มูลนิธิเพื่อนมุสลิม", "มูลนิธิเพื่อนมุสลิม", False),
    (r"อัล-?อิศลาห|สมาคมบางกอกน้อย", "อัล-อิศลาหฺ สมาคม บางกอกน้อย", True),
    (r"สายสัมพันธ์|saisampan", "สายสัมพันธ์", True),
    (r"ส\.?\s*วงศ์เสงี่ยม|มานพ\s*วงศ์เสงี่ยม", "สำนักพิมพ์ ส.วงศ์เสงี่ยม", True),
    (r"ศูนย์หนังสืออิสลาม", "ศูนย์หนังสืออิสลาม กรุงเทพฯ", True),
    (r"สมาคมนักเรียนเก่าอาหรับ", "สมาคมนักเรียนเก่าอาหรับ", True),
    (r"มูลนิธิมุนาดิยา|munadiya", "มูลนิธิมุนาดิยา", False),
    (r"สถาบันอิบนุบาซ", "สถาบันอิบนุบาซเพื่ออิสลามศึกษา", False),
    (r"กลุ่มฟิตยะตุลฮัก", "กลุ่มฟิตยะตุลฮัก", True),
    (r"อัร-?ร็อบวะฮ|ร๊อบวะฮ", "สำนักงานความร่วมมือเพื่อการเผยแพร่และสอนอิสลาม อัร-ร็อบวะฮฺ กรุงริยาด", False),
    (r"islamhouse\.com|อิสลามเฮาส์", "IslamHouse.com", False),
    (r"salafythai\.com", "SalafyThai.com", False),
    (r"salafipublications\.com|salafi\s*publications", "Salafi Publications", False),
    (r"salafimanhaj\.com", "salafimanhaj.com", False),
    (r"abuiyaad\.com", "AbuIyaad.com", False),
    (r"abukhadeejah\.com", "AbuKhadeejah.com", False),
    (r"albaanee\.com", "albaanee.com", False),
    (r"darussalam", "Darussalam", False),
    (r"miraath\s+publications", "Miraath Publications", False),
    (r"dar\s+as-?sunnah", "Dar as-sunnah Publishers", False),
]

CATEGORY_RULES = [
    (r"เตาฮีด|ชิริก|tawhid|tawheed|shirk|التوحيد", "เตาฮีด"),
    (r"อะกีดะฮ|หลักศรัทธา|อีหม่าน|aqidah|aqeedah|creed|العقيدة", "อะกีดะฮฺ"),
    (r"มันฮัจ|manhaj|methodology", "มันฮัจญ์"),
    (r"ซะละฟ|สะลัฟ|salafi|salafiyyah", "ซะละฟียะฮฺ"),
    (r"กุรอาน|ตัฟซีร|ตัจวีด|qur'?an|tafsir|tafseer|التفسير", "อัลกุรอานและตัฟซีร"),
    (r"หะดีษ|หะดิษ|ซุนนะฮ|บุคอรี|hadith|hadeeth|sunnah|bukhari|muslim", "หะดีษและซุนนะฮฺ"),
    (r"ฟิกฮ|ละหมาด|นมาซ|ซะกาต|ศีลอด|ฮัจญ|อุมเราะฮ|รอมฎอน|fiqh|salah|prayer|zakat|fasting|hajj|umrah|ramadan", "ฟิกฮฺและอิบาดะฮฺ"),
    (r"ดุอา|ซิกิร|มารยาท|จริยธรรม|ตัซกียะฮ|dua|dhikr|adhkar|manners|tazkiyah|الأذكار", "ตัซกียะฮฺและตัรบียะฮฺ"),
    (r"ชีวประวัติ|ประวัติศาสตร์|เศาะฮาบะฮ|seerah|sirah|biography|history|companions", "ชีวประวัติและประวัติศาสตร์"),
    (r"ชีอะฮ|ซูฟี|บิดอะฮ|อุตริกรรม|อัชอะรี|shia|sufi|bid'?ah|ash'?ari|khawarij", "นิกายและอุตริกรรม"),
    (r"แต่งงาน|นิกาห|ครอบครัว|สามี|ภรรยา|เลี้ยงลูก|marriage|family|parenting", "การแต่งงานและครอบครัว"),
    (r"สตรี|ผู้หญิง|ฮิญาบ|women|woman|hijab|niqab", "สตรีและอิสลาม"),
    (r"ฟัตวา|ถาม-?ตอบ|fatwa|fataawa|questions", "ถาม-ตอบ"),
]


def load_env():
    env = dict(os.environ)
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    return env


def run_fs_helper(env: dict, *cmd_args: str):
    res = subprocess.run(
        ["node", str(FIRESTORE_HELPER), *cmd_args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
    )
    if res.returncode != 0:
        raise RuntimeError(f"firestore_helper {' '.join(cmd_args)} failed: {res.stderr.strip()}")
    return json.loads(res.stdout)


def norm_key(text: str) -> str:
    s = unicodedata.normalize("NFD", str(text or "").lower())
    s = re.sub(r"[\u0300-\u036f\u0e3a\u0e4c]", "", s)
    s = re.sub(r"\.pdf$", "", s, flags=re.I)
    s = re.sub(r"[^\w\u0e00-\u0e7f\u0600-\u06ff]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def drive_id_from(url: str) -> str:
    if not url:
        return ""
    m = re.search(r"/file/d/([a-zA-Z0-9_-]+)|[?&]id=([a-zA-Z0-9_-]+)", url)
    return (m.group(1) or m.group(2)) if m else ""


def clean_title(raw: str) -> str:
    s = re.sub(r"\.pdf$", "", str(raw or ""), flags=re.I)
    s = re.sub(r"[_]+", " ", s)
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s


def detect_language(text: str) -> str:
    thai = len(re.findall(r"[\u0E00-\u0E7F]", text))
    arabic = len(re.findall(r"[\u0600-\u06FF]", text))
    latin = len(re.findall(r"[A-Za-z]", text))
    total = thai + arabic + latin
    if total < 5:
        return "ไทย"
    if thai / total > 0.20:
        return "ไทย"
    if arabic / total > 0.50:
        return "อาหรับ"
    return "อังกฤษ"


def detect_category(text: str) -> str:
    for pat, cat in CATEGORY_RULES:
        if re.search(pat, text, re.I):
            return cat
    return "เบ็ดเตล็ด"


def detect_publisher_and_restricted(text: str, default_restricted: bool) -> tuple[str, bool]:
    for pat, pub, is_restricted in PUBLISHER_RULES:
        if re.search(pat, text, re.I):
            return pub, (True if is_restricted else default_restricted)
    return "", default_restricted


def detect_year(text: str) -> str:
    m = re.search(r"(?:พิมพ์ครั้งที่|พ\.ศ\.|©|copyright|published|edition)[^\n\r]{0,30}?\b((?:19|20|25)\d{2})\b", text, re.I)
    if not m:
        return ""
    y = int(m.group(1))
    if 2500 <= y <= 2600:
        return str(y - 543)
    if 1950 <= y <= 2030:
        return str(y)
    return ""


def inspect_drive_pdf(item: dict, default_restricted: bool = False) -> dict | None:
    """Downloads a Drive PDF to a temp file and extracts real metadata via PyMuPDF."""
    did = item["drive_id"]
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE

    dl_url = f"https://drive.usercontent.google.com/download?id={did}&export=download&confirm=t"
    filename = item.get("filename", "")
    data = b""

    try:
        req = urllib.request.Request(dl_url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=45, context=ctx) as resp:
            cd = resp.headers.get("Content-Disposition", "")
            if not filename and cd:
                m_fn = re.search(r"filename\*=UTF-8''([^;\r\n]+)", cd, re.I)
                if m_fn:
                    filename = urllib.request.unquote(m_fn.group(1))
                else:
                    m_fn2 = re.search(r'filename="?([^";\r\n]+)"?', cd, re.I)
                    if m_fn2:
                        raw_fn = m_fn2.group(1)
                        try:
                            filename = raw_fn.encode("latin-1").decode("utf-8")
                        except Exception:
                            filename = raw_fn
            data = resp.read()
    except Exception as e:
        print(f"   [skip] Could not download Drive PDF {did}: {e}", flush=True)
        return None

    if not data[:5].startswith(b"%PDF-"):
        print(f"   [skip] Drive ID {did} is not a public PDF (may be private/folder/HTML)", flush=True)
        return None

    pages = 0
    front_text = ""
    pdf_title = ""
    try:
        import pymupdf
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tf:
            tf.write(data)
            tmp_path = tf.name
        try:
            doc = pymupdf.open(tmp_path)
            pages = len(doc)
            pdf_title = (doc.metadata or {}).get("title") or ""
            chunks = []
            for pno in list(range(0, min(5, pages))) + ([pages - 1] if pages > 5 else []):
                t = doc[pno].get_text().strip()
                if t:
                    chunks.append(t[:1200])
            front_text = "\n".join(chunks)
            doc.close()
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    except Exception as e:
        print(f"   [warn] PyMuPDF error for {did}: {e}", flush=True)

    caption = (item.get("caption") or "").strip()
    caption_first_line = caption.splitlines()[0].strip() if caption else ""
    caption_first_line = re.sub(r"https?://\S+", "", caption_first_line).strip()

    title = clean_title(filename) or clean_title(caption_first_line) or clean_title(pdf_title) or f"หนังสือใหม่ ({did[:8]})"
    search_space = f"{title}\n{filename}\n{caption}\n{front_text}"

    language = detect_language(f"{title}\n{front_text[:1500]}")
    category = detect_category(search_space)
    publisher, restricted = detect_publisher_and_restricted(search_space, default_restricted)
    year = detect_year(front_text)
    book_type = "บทความ" if (0 < pages <= 12) else "หนังสือ"
    size_bytes = len(data)

    return {
        "title": title,
        "author": [],
        "translator": [],
        "publisher": publisher,
        "category": category,
        "type": book_type,
        "year": year,
        "pages": pages,
        "language": language,
        "description": "",
        "restricted": restricted,
        "driveUrl": f"https://drive.google.com/file/d/{did}/view",
        "coverUrl": f"/api/drive-thumb/{did}",
        "sourceFile": filename or f"{did}.pdf",
        "sizeBytes": size_bytes,
        "size": f"{size_bytes / (1024 * 1024):.2f} MB",
        "format": "PDF",
        "downloadCount": 0,
        "autoImported": True,
        "source": f"telegram:{item.get('chat', '')}",
    }


def expand_drive_folder(folder_id: str, depth: int = 0, max_depth: int = 3, seen: set | None = None) -> list[dict]:
    if seen is None:
        seen = set()
    if folder_id in seen or depth > max_depth:
        return []
    seen.add(folder_id)
    url = f"https://drive.google.com/embeddedfolderview?id={folder_id}#list"
    try:
        raw = urllib.request.urlopen(
            urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}),
            timeout=20,
        ).read().decode("utf-8", "ignore")
    except Exception:
        return []

    found = []
    for m in re.finditer(
        r'href="https://drive\.google\.com/file/d/([a-zA-Z0-9_-]+)/view[^"]*"[^>]*>.*?class="flip-entry-title"[^>]*>([^<]+)<',
        raw,
        re.S,
    ):
        did = m.group(1)
        name = html_lib.unescape(m.group(2)).strip()
        if name.lower().endswith(".pdf"):
            found.append({"drive_id": did, "filename": name, "from_folder": folder_id})

    for m in re.finditer(
        r'href="https://drive\.google\.com/drive/folders/([a-zA-Z0-9_-]+)[^"]*"[^>]*>.*?class="flip-entry-title"[^>]*>([^<]+)<',
        raw,
        re.S,
    ):
        sfid = m.group(1)
        if sfid != folder_id:
            found.extend(expand_drive_folder(sfid, depth + 1, max_depth, seen))
    return found


def build_client(env: dict) -> TelegramClient:
    api_id = int(env["TG_API_ID"])
    api_hash = env["TG_API_HASH"]
    session_str = (env.get("TG_SESSION_STRING") or "").strip()
    if session_str:
        return TelegramClient(StringSession(session_str), api_id, api_hash)
    return TelegramClient(str(SESSION_PATH), api_id, api_hash)


async def ensure_authorized(client: TelegramClient, use_qr: bool):
    await client.connect()
    if await client.is_user_authorized():
        return
    if use_qr:
        import qrcode
        qr_login = await client.qr_login()
        qr_img_path = SCRIPTS_DIR / ".telegram-qr.png"
        qrcode.make(qr_login.url).save(qr_img_path)
        print(f"\n>>> Opening QR code image: {qr_img_path}", flush=True)
        print(">>> Telegram -> Settings -> Devices -> Link Desktop Device -> Scan QR", flush=True)
        try:
            os.startfile(str(qr_img_path))
        except Exception:
            pass
        try:
            await qr_login.wait(timeout=120)
        except Exception as e:
            if "SessionPasswordNeeded" in type(e).__name__ or "password" in str(e).lower():
                import getpass
                pw = getpass.getpass("Enter your Telegram 2FA password: ")
                await client.sign_in(password=pw)
            else:
                raise
        qr_img_path.unlink(missing_ok=True)
        print(">>> QR login successful!", flush=True)
    else:
        await client.start()


async def find_chats(client: TelegramClient, names: list[str]):
    dialogs = []
    async for d in client.iter_dialogs():
        dialogs.append(d)
    matched = []
    seen_ids = set()
    for raw in names:
        needle = raw.strip()
        if not needle:
            continue
        low = needle.lower()
        uname = low.lstrip("@")
        hit = None
        if needle.isdigit():
            hit = next((d.entity for d in dialogs if str(d.entity.id) == needle), None)
        if not hit:
            hit = next(
                (d.entity for d in dialogs if getattr(d.entity, "username", None) and d.entity.username.lower() == uname),
                None,
            )
        if not hit:
            hit = next((d.entity for d in dialogs if d.name and low in d.name.lower()), None)
        if hit and hit.id not in seen_ids:
            seen_ids.add(hit.id)
            matched.append((needle, hit))
        elif not hit:
            print(f"WARNING: Telegram chat not found: {needle!r}", flush=True)
    return matched


def extract_items_from_message(msg, chat_title: str, entity_id: int, seen_did: set, seen_sz: set, seen_fn: set, seen_folders: set):
    drive_items = []
    tg_pdfs = []
    text = msg.message or ""
    dt = msg.date.isoformat() if msg.date else ""

    for m in DRIVE_FILE_RE.finditer(text):
        did = m.group(1)
        if did in seen_did:
            continue
        seen_did.add(did)
        drive_items.append({
            "kind": "drive_link",
            "chat": chat_title,
            "chat_id": entity_id,
            "msg_id": msg.id,
            "date": dt,
            "drive_id": did,
            "drive_url": f"https://drive.google.com/file/d/{did}/view",
            "filename": "",
            "caption": text[:400],
        })

    for m in DRIVE_FOLDER_RE.finditer(text):
        fid = m.group(1)
        if fid in seen_folders:
            continue
        seen_folders.add(fid)
        expanded = expand_drive_folder(fid)
        for fitem in expanded:
            did = fitem["drive_id"]
            fk = norm_key(fitem["filename"])
            if did in seen_did or (len(fk) >= 6 and fk in seen_fn):
                continue
            seen_did.add(did)
            if fk:
                seen_fn.add(fk)
            drive_items.append({
                "kind": "drive_folder_pdf",
                "chat": chat_title,
                "chat_id": entity_id,
                "msg_id": msg.id,
                "date": dt,
                "from_folder": fitem["from_folder"],
                "drive_id": did,
                "drive_url": f"https://drive.google.com/file/d/{did}/view",
                "filename": fitem["filename"],
                "caption": text[:400],
            })

    if msg.document:
        mime = (msg.document.mime_type or "").lower()
        fname = ""
        for attr in msg.document.attributes or []:
            if isinstance(attr, DocumentAttributeFilename):
                fname = attr.file_name
                break
        if mime == "application/pdf" or fname.lower().endswith(".pdf"):
            sz = int(msg.document.size or 0)
            fn = fname or f"tg_{msg.id}.pdf"
            fk = norm_key(fn)
            if not ((sz > 10000 and sz in seen_sz) or (len(fk) >= 6 and fk in seen_fn)):
                if sz > 10000:
                    seen_sz.add(sz)
                if fk:
                    seen_fn.add(fk)
                tg_pdfs.append({
                    "kind": "telegram_pdf",
                    "chat": chat_title,
                    "chat_id": entity_id,
                    "msg_id": msg.id,
                    "date": dt,
                    "filename": fn,
                    "size_bytes": sz,
                    "caption": text[:400],
                })

    return drive_items, tg_pdfs


def publish_drive_items(env: dict, items: list[dict], default_restricted: bool, dry_run: bool) -> list[dict]:
    if not items:
        return []
    ready = []
    for idx, item in enumerate(items, 1):
        print(f"   [{idx}/{len(items)}] Inspecting Drive PDF {item['drive_id']} ({item.get('filename') or 'link'})...", flush=True)
        book = inspect_drive_pdf(item, default_restricted=default_restricted)
        if book:
            print(f"      -> {book['title']} | {book['language']} | {book['category']} | pub={book['publisher']!r} | p={book['pages']} | restr={book['restricted']}", flush=True)
            ready.append(book)

    if not ready:
        return []
    if dry_run:
        print(f"   [DRY-RUN] Would publish {len(ready)} new book(s) to Firestore.", flush=True)
        return ready

    with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tf:
        json.dump(ready, tf, ensure_ascii=False, indent=2)
        tmp_json = tf.name
    try:
        res = run_fs_helper(env, "publish-books", tmp_json)
        print(f"   PUBLISHED {len(res['published'])} book(s)! lastBookId={res['lastBookId']}, catalog rev={res['rev']}", flush=True)
        return res["published"]
    finally:
        try:
            os.unlink(tmp_json)
        except OSError:
            pass


def load_combined_state(env: dict, use_remote: bool) -> dict:
    local_state = json.loads(STATE_FILE.read_text(encoding="utf-8")) if STATE_FILE.exists() else {"chats": {}, "knownDriveIds": []}
    if not use_remote:
        return local_state
    try:
        remote = run_fs_helper(env, "get-sync-state")
        merged_chats = dict(remote.get("chats") or {})
        for cid, info in (local_state.get("chats") or {}).items():
            if cid not in merged_chats or info.get("last_message_id", 0) > merged_chats[cid].get("last_message_id", 0):
                merged_chats[cid] = info
        known = list(set(remote.get("knownDriveIds") or []) | set(local_state.get("knownDriveIds") or []))
        return {"chats": merged_chats, "knownDriveIds": known}
    except Exception as e:
        print(f"   [warn] Could not read remote state (using local): {e}", flush=True)
        return local_state


def save_combined_state(env: dict, state: dict, use_remote: bool, dry_run: bool):
    if dry_run:
        return
    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    if use_remote:
        with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tf:
            json.dump(state, tf, ensure_ascii=False)
            tmp_path = tf.name
        try:
            run_fs_helper(env, "save-sync-state", tmp_path)
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


async def export_session_string(env: dict):
    if not SESSION_PATH.with_suffix(".session").exists():
        raise SystemExit(f"Local session not found: {SESSION_PATH}.session — run --scan --qr first.")
    client = TelegramClient(str(SESSION_PATH), int(env["TG_API_ID"]), env["TG_API_HASH"])
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise SystemExit("Session is not authorized. Run --scan --qr first.")
        s = StringSession.save(client.session)
        print("\n=== COPY THIS INTO GITHUB SECRET: TG_SESSION_STRING ===")
        print(s)
        print("=======================================================\n")
    finally:
        await client.disconnect()


async def run_sync(args):
    env = load_env()
    if not env.get("TG_API_ID") or not env.get("TG_API_HASH"):
        raise SystemExit(f"Missing TG_API_ID / TG_API_HASH in environment or {ENV_FILE}")

    if args.export_session_string:
        await export_session_string(env)
        return

    chat_names = [c.strip() for c in (args.chat or env.get("TG_CHAT_NAME", "Al-Maktabah Al-Athariyyah")).split(",") if c.strip()]
    use_remote_state = not args.local_only

    state = load_combined_state(env, use_remote=use_remote_state)
    chats_state = state.setdefault("chats", {})
    seen_did = set(state.get("knownDriveIds") or [])
    seen_sz = set()
    seen_fn = set()
    seen_folders = set()

    # Only read the full 1,700+ books collection when doing a full scan or --full-dedupe
    if args.scan or args.full_dedupe:
        print("1. Loading full catalog from Firestore for deduplication...", flush=True)
        live_books = run_fs_helper(env, "list-books")
        for b in live_books:
            did = drive_id_from(b.get("driveUrl", ""))
            if did:
                seen_did.add(did)
            if b.get("sizeBytes", 0) > 10000:
                seen_sz.add(b["sizeBytes"])
            if b.get("title"):
                seen_fn.add(norm_key(b["title"]))
            if b.get("sourceFile"):
                seen_fn.add(norm_key(b["sourceFile"]))
        print(f"   Live Firestore books loaded: {len(live_books)} (known Drive IDs: {len(seen_did)})", flush=True)
    else:
        print(f"1. Incremental mode (low quota): using {len(seen_did)} cached Drive IDs & {len(chats_state)} chat cursors.", flush=True)

    client = build_client(env)
    await ensure_authorized(client, use_qr=args.qr)

    try:
        targets = await find_chats(client, chat_names)
        if not targets:
            raise SystemExit("No matching Telegram chats found.")

        if args.watch:
            target_entities = [ent for _, ent in targets]
            title_by_id = {ent.id: getattr(ent, "title", lbl) for lbl, ent in targets}
            print("\n=== REAL-TIME WATCH MODE ACTIVE ===", flush=True)
            for lbl, ent in targets:
                print(f"   Listening to: {getattr(ent, 'title', lbl)} (id={ent.id})", flush=True)
            print("   Press Ctrl+C to stop.\n", flush=True)

            @client.on(events.NewMessage(chats=target_entities))
            async def on_new_message(event):
                msg = event.message
                ent_id = event.chat_id
                # Telethon event.chat_id for supergroups has -100 prefix; normalize to bare entity.id
                bare_id = abs(ent_id)
                if str(bare_id).startswith("100") and int(str(bare_id)[3:]) in title_by_id:
                    bare_id = int(str(bare_id)[3:])
                chat_title = title_by_id.get(bare_id, str(bare_id))
                d_items, t_pdfs = extract_items_from_message(msg, chat_title, bare_id, seen_did, seen_sz, seen_fn, seen_folders)
                chats_state[str(bare_id)] = {"chat_title": chat_title, "last_message_id": max(msg.id, chats_state.get(str(bare_id), {}).get("last_message_id", 0))}
                if d_items:
                    print(f"\n[LIVE] New Drive item(s) in {chat_title} (msg #{msg.id}): {len(d_items)}", flush=True)
                    if args.auto_publish:
                        publish_drive_items(env, d_items, default_restricted=args.default_restricted, dry_run=args.dry_run)
                if t_pdfs:
                    print(f"\n[LIVE] Direct Telegram PDF in {chat_title} (msg #{msg.id}): {[x['filename'] for x in t_pdfs]}", flush=True)
                    if args.download:
                        DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
                        for item in t_pdfs:
                            safe_name = re.sub(r'[<>:"/\\|?*]', "_", item["filename"])
                            await client.download_media(msg, file=str(DOWNLOAD_DIR / safe_name))
                            print(f"   Downloaded to {DOWNLOAD_DIR / safe_name}", flush=True)
                state["knownDriveIds"] = sorted(seen_did)
                save_combined_state(env, state, use_remote=use_remote_state, dry_run=args.dry_run)

            await client.run_until_disconnected()
            return

        # Batch scan / incremental mode
        missing_drive = []
        missing_pdfs = []
        per_chat_summary = []

        for label, entity in targets:
            cid = str(entity.id)
            title = getattr(entity, "title", label)
            min_id = chats_state.get(cid, {}).get("last_message_id", 0) if args.incremental else 0
            print(f"\n2. Scanning chat: {title} (id={cid}, min_id={min_id})...", flush=True)

            max_msg_id = min_id
            scanned = 0
            c_drive = 0
            c_pdfs = 0

            async for msg in client.iter_messages(entity, min_id=min_id, reverse=True):
                scanned += 1
                if msg.id > max_msg_id:
                    max_msg_id = msg.id
                d_items, t_pdfs = extract_items_from_message(msg, title, entity.id, seen_did, seen_sz, seen_fn, seen_folders)
                missing_drive.extend(d_items)
                missing_pdfs.extend(t_pdfs)
                c_drive += len(d_items)
                c_pdfs += len(t_pdfs)

            chats_state[cid] = {"chat_title": title, "last_message_id": max_msg_id}
            per_chat_summary.append({
                "chat": title,
                "scanned_messages": scanned,
                "new_drive_pdfs": c_drive,
                "new_tg_pdfs": c_pdfs,
            })
            print(f"   Done {title}: {scanned} new msgs | {c_drive} new Drive PDFs | {c_pdfs} new TG PDFs", flush=True)

        report = {
            "chats": per_chat_summary,
            "missing_drive_links": missing_drive,
            "missing_pdfs": missing_pdfs,
        }
        MISSING_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

        print("\n=== SYNC SUMMARY ===")
        print(f"New Google Drive PDFs (files + folders): {len(missing_drive)}")
        print(f"New Direct Telegram PDFs               : {len(missing_pdfs)}")

        if args.auto_publish and missing_drive:
            print("\n3. Auto-publishing new Google Drive PDFs to Firestore...", flush=True)
            publish_drive_items(env, missing_drive, default_restricted=args.default_restricted, dry_run=args.dry_run)

        if args.download and missing_pdfs:
            DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
            print(f"\n4. Downloading {len(missing_pdfs)} direct Telegram PDFs...", flush=True)
            entity_by_id = {e.id: e for _, e in targets}
            for idx, item in enumerate(missing_pdfs, 1):
                safe_name = re.sub(r'[<>:"/\\|?*]', "_", item["filename"])
                out_path = DOWNLOAD_DIR / safe_name
                if out_path.exists() and out_path.stat().st_size == item["size_bytes"]:
                    continue
                ent = entity_by_id.get(item["chat_id"])
                msg = await client.get_messages(ent, ids=item["msg_id"])
                if msg and msg.document:
                    print(f"   [{idx}/{len(missing_pdfs)}] downloading: {safe_name}", flush=True)
                    await client.download_media(msg, file=str(out_path))

        state["knownDriveIds"] = sorted(seen_did)
        save_combined_state(env, state, use_remote=use_remote_state, dry_run=args.dry_run)
        print("Sync state saved.")
    finally:
        await client.disconnect()


def main():
    p = argparse.ArgumentParser(description="Auto-sync books from Telegram groups + Drive folders to Al-Maktabah")
    p.add_argument("--scan", action="store_true", help="Full scan of all configured groups")
    p.add_argument("--incremental", action="store_true", help="Only scan messages newer than last_message_id")
    p.add_argument("--watch", action="store_true", help="Real-time listener on this PC (instant auto-sync)")
    p.add_argument("--auto-publish", action="store_true", help="Automatically inspect & publish new Drive PDFs to Firestore")
    p.add_argument("--default-restricted", action="store_true", help="Mark all auto-imported books as restricted=true until reviewed")
    p.add_argument("--dry-run", action="store_true", help="Inspect and preview without writing to Firestore")
    p.add_argument("--download", action="store_true", help="Download direct Telegram PDF attachments locally")
    p.add_argument("--full-dedupe", action="store_true", help="Load full Firestore books list to seed known Drive IDs")
    p.add_argument("--local-only", action="store_true", help="Do not read/write metadata/telegramSync in Firestore")
    p.add_argument("--qr", action="store_true", help="Sign in by scanning a QR code with Telegram mobile app")
    p.add_argument("--export-session-string", action="store_true", help="Export local .session as StringSession for GitHub Actions")
    p.add_argument("--chat", default="", help="Comma-separated Telegram group names")
    args = p.parse_args()
    if not (args.scan or args.incremental or args.watch or args.export_session_string):
        args.incremental = True
    asyncio.run(run_sync(args))


if __name__ == "__main__":
    main()
