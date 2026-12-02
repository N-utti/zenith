"""AI 첨부 글자 추출(README 51) — 올린 파일에서 평문을 뽑는다. 신뢰불가 입력 파싱이라 상한을 먼저 건다.

형식: txt·md·csv(UTF-8, 안 되면 CP949) · docx(zip 안 word/document.xml) · xlsx(openpyxl 읽기 전용) ·
pdf(pdfplumber — 문단·표, README 68) · hwpx(zip 안 Contents/section*.xml). 구형 hwp(바이너리)·그 밖은 `Unsupported`.
사진(png·jpg·gif·webp, README 80)은 글자를 뽑지 않는다 — `image_jpeg` 가 모델에 보낼 JPEG 로 줄인다(`extract()` 에선 `Unsupported`).
글자가 하나도 없으면(스캔 PDF 등) `Empty`. 결과는 MAX_CHARS 에서 자른다 — 프롬프트에 들어갈 때 다시
예산(AI_DOC_MAX_CHARS)에 맞춰 잘린다. CPU 작업이라 호출자는 스레드로 돌린다(`asyncio.to_thread`).
"""

import base64
import csv
import io
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import xml.etree.ElementTree as ET
import xml.parsers.expat as expat
import zipfile
from pathlib import Path

import openpyxl

MAX_CHARS = 200_000  # 저장 상한 — 그 뒤는 버린다(프롬프트 예산 5만 자보다 넉넉히)
MAX_ZIP_MEMBER = (
    10 * 1024 * 1024
)  # zip 한 항목 압축 해제 상한 — zip 폭탄(29MB XML 하나가 560MB·5초였다, 보안 리뷰)
# zip 전체 압축 해제 상한(docx·hwpx·xlsx 공통 — openpyxl 은 sharedStrings 를 통째로 올린다)
MAX_ZIP_TOTAL = 30 * 1024 * 1024
MAX_ZIP_ENTRIES = 2000  # 항목 수 — 빈 항목 10만 개로 ZipInfo·이름 색인을 부풀리는 걸 막는다(리뷰). 실제 문서는 수십 개
# PDF 한 건의 시간 상한 — 넘으면 작업자 프로세스를 죽인다. 1KB 파일이 Form XObject 반복(`/X0 Do`)으로 수십 초~수십
# 분을 붙잡을 수 있다(리뷰 재현). 쪽 수(300)·글자·칸·메모리 상한은 작업자(pdfwork.py)가 건다
MAX_PDF_SECONDS = 30.0
MAX_PDF_JSON = (
    8 * 1024 * 1024
)  # 작업자 출력 상한 — 정상 상한(19만 자·2만 칸·2만 블록)이면 3MB 안쪽이다
log = logging.getLogger(__name__)
_PDF_WORKER = Path(__file__).with_name("pdfwork.py")
_PDF_SLOTS = threading.BoundedSemaphore(
    2
)  # 동시에 뜨는 작업자 수 — AI 첨부 경로엔 다른 동시성 상한이 없다
_CID = re.compile(r"\(cid:\d+\)")
PDF_CUT_NOTE = "(PDF 가 길어 여기서 끊는다)"
MAX_XLSX_CELLS = 200_000
SUPPORTED = ("txt", "md", "csv", "docx", "xlsx", "pdf", "hwpx")
# 사진(README 80) — 글자를 뽑지 않고 모델에 그림으로 보낸다. 형식은 확장자가 아니라 Pillow 가 앞 바이트로 판정한다
IMAGE_EXTS = ("png", "jpg", "jpeg", "gif", "webp")
IMAGE_MAX_EDGE = 1568  # 긴 변 — 모델이 어차피 이 근처로 줄여 읽는다. 줄여 보내면 토큰(≈ 가로×세로/750)과 전송이 준다
# 풀기 전 화소 상한(머리말의 크기로 판정 — 압축 폭탄). 기본(baseline) JPEG 는 draft 로 1/8 까지 줄여 풀어 넉넉히,
# 나머지는 통째로 푼다. 진행형 JPEG 는 줄여 풀어도 계수 버퍼를 그림 전체만큼 잡아(0.9MB 파일이 480MB — 리뷰 재현) 낮은 쪽
IMAGE_MAX_PIXELS_JPEG = 80_000_000
IMAGE_MAX_PIXELS = 25_000_000

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"


class Unsupported(ValueError):
    """형식을 모르거나 깨진 파일(확장자·서명·파싱 오류)."""


class Empty(ValueError):
    """읽을 글자가 없다(스캔 PDF·빈 표)."""


def extract(name: str, data: bytes) -> str:
    """파일 이름의 확장자로 가르고, zip 계열은 서명까지 본다. 돌려주는 글은 MAX_CHARS 이내.
    파서가 내는 어떤 예외든 `Unsupported` 로 — 깨진 파일이 500 이 되지 않게(리뷰)."""
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in SUPPORTED:
        raise Unsupported(ext)
    try:
        if ext in ("txt", "md"):
            text = _decode(data)
        elif ext == "csv":
            text = _csv(_decode(data))
        elif ext == "docx":
            text = _docx(_zip(data))
        elif ext == "hwpx":
            text = _hwpx(_zip(data))
        elif ext == "xlsx":
            _zip(data).close()  # 서명·압축 해제 총량 상한은 여기서, 읽기는 openpyxl 이
            text = _xlsx(data)
        else:
            text = _pdf(data)
    except (Unsupported, Empty):
        raise
    except Exception as e:  # noqa: BLE001 — ET.ParseError·zlib.error·_csv.Error·RuntimeError(암호 zip)… 전부 형식 오류
        raise Unsupported(ext) from e
    text = "\n".join(line.rstrip() for line in text.splitlines())
    text = re.sub(r"\n{3,}", "\n\n", text).strip()  # 빈 줄 연속은 둘로 — 예산을 먹지 않게(리뷰)
    text = _clean(text)
    if not text:
        raise Empty(ext)
    return text[:MAX_CHARS]


def is_image(name: str) -> bool:
    return "." in name and name.rsplit(".", 1)[-1].lower() in IMAGE_EXTS


def image_jpeg(data: bytes) -> bytes:
    """사진 → 모델에 보낼 JPEG(긴 변 IMAGE_MAX_EDGE 이하, 촬영 방향 적용, 투명은 흰 바탕, 움직이는 그림은 첫 장).
    png·jpeg·gif·webp 만 연다. 깨졌거나 너무 큰 그림은 `Unsupported`. CPU 작업 — 호출자가 스레드로."""
    from PIL import Image, ImageOps  # 사진을 받을 때만 올린다

    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG", "GIF", "WEBP")) as im:
            # MPO = 폰의 HDR·다중 사진 JPEG(첫 장만 쓴다)
            baseline = im.format in ("JPEG", "MPO") and not im.info.get("progressive")
            limit = IMAGE_MAX_PIXELS_JPEG if baseline else IMAGE_MAX_PIXELS
            if im.width * im.height > limit:
                raise Unsupported("image-too-large")
            # JPEG 만 — 줄여서 푼다(다른 형식엔 아무 일 없음)
            im.draft("RGB", (IMAGE_MAX_EDGE, IMAGE_MAX_EDGE))
            # draft 는 짧은 변이 이미 작으면 안 줄인다(65000×1200 파노라마 = 234MB, Codex 리뷰) — 실제로 풀 크기로 한 번 더
            if im.width * im.height > IMAGE_MAX_PIXELS:
                raise Unsupported("image-too-large")
            im.thumbnail((IMAGE_MAX_EDGE, IMAGE_MAX_EDGE))
            # 폰 사진은 돌려 찍혀 있다 — 안 돌리면 글자가 누워 읽힌다. 줄인 뒤에 돌린다: exif_transpose 는 사본을 만들어
            # 먼저 하면 풀린 원본이 한 벌 더 든다(리뷰). 상자가 정사각이라 결과는 같다
            im = ImageOps.exif_transpose(im)
            if im.mode in ("RGBA", "LA", "P", "PA"):
                im = im.convert("RGBA")
                flat = Image.new("RGB", im.size, "white")
                flat.paste(im, mask=im.getchannel("A"))
                im = flat
            else:
                im = im.convert("RGB")
            out = io.BytesIO()
            im.save(out, "JPEG", quality=85)
            return out.getvalue()
    except Unsupported:
        raise
    except Exception as e:  # noqa: BLE001 — UnidentifiedImageError·DecompressionBombError·OSError(잘린 파일)… 전부 형식 오류
        raise Unsupported("image") from e


def image_block(jpeg: bytes) -> dict:
    """`image_jpeg` 결과 → Anthropic 그림 블록(user 메시지 content 에 넣는다)."""
    return {
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": "image/jpeg",
            "data": base64.b64encode(jpeg).decode(),
        },
    }


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp949", errors="replace")


def _csv(text: str) -> str:
    rows = csv.reader(io.StringIO(text))
    return "\n".join(" | ".join(c.strip() for c in row) for row in rows)


def _zip(data: bytes) -> zipfile.ZipFile:
    if not data.startswith(b"PK"):
        raise Unsupported("zip")
    z = zipfile.ZipFile(io.BytesIO(data))  # BadZipFile 은 extract() 가 Unsupported 로 바꾼다
    infos = z.infolist()
    if (
        len(infos) > MAX_ZIP_ENTRIES
        or any(i.file_size > MAX_ZIP_MEMBER for i in infos)
        or sum(i.file_size for i in infos) > MAX_ZIP_TOTAL
    ):
        raise Unsupported(
            "zip-too-large"
        )  # 선언 크기 기준 — CPython 은 읽을 때 선언 크기에서 출력을 끊는다
    for info in infos:
        _no_dtd(z, info)
    return z


class _RootSeen(Exception):
    """첫 요소까지 봤다 — DOCTYPE 은 그 앞에만 올 수 있다."""


def _no_dtd(z: zipfile.ZipFile, info: zipfile.ZipInfo) -> None:
    """zip 항목이 XML 이고 엔티티를 정의할 수 있는 DOCTYPE(내부 서브셋)을 가졌으면 거절한다. 내부 엔티티는 707바이트 docx 를 11.7MB 로 부풀린다(보안 점검
    2026-12-02 재현 — expat 은 배율 100 아래를 막지 않고, 항목 상한 10MB 면 1GB 가 된다). 워드·한글·엑셀은 DOCTYPE 을 쓰지 않는다.
    이름이 아니라 내용으로 본다(openpyxl 은 rels 가 가리키는 아무 이름이나 XML 로 읽는다). 실제 파서와 같은 expat 으로 첫 요소
    앞까지만 읽어, 인코딩(UTF-16)으로 숨긴 DOCTYPE 도 잡고 비용은 항목마다 수십 바이트다. 그림 같은 비 XML 은 expat 오류로
    지나간다 — 이 프로세스의 XML 파서는 전부 expat 이라(lxml 을 들이면 다시 볼 것) 여기서 못 읽는 것은 뒤에서도 못 읽는다."""
    parser = expat.ParserCreate()
    # expat 2.6+ 는 끝나지 않은 토큰이 있으면 다시 읽기를 미룬다. 14만 자 주석 뒤의 DOCTYPE 이 마지막까지 처리되지 않아
    # 통과했다(리뷰 재현). 미루기를 끄고, 아래에서 남은 버퍼도 끝까지 비운다
    parser.SetReparseDeferralEnabled(False)

    def reject(*_a: object) -> None:
        raise Unsupported("xml-dtd")

    def doctype(_name: str, _system: str | None, _public: str | None, subset: int) -> None:
        # 엔티티는 내부 서브셋(`[ … ]`)에서만 정의된다. 바깥 DTD 만 가리키는 선언(문서에 든 SVG 그림의
        # `<!DOCTYPE svg PUBLIC …>`)은 expat 이 읽어 오지 않아 해가 없다 — 멀쩡한 문서를 거절하지 않게 통과(Codex 리뷰).
        # ponytail: 내부 서브셋을 쓰는 옛 일러스트레이터 SVG 가 든 문서는 거절된다. 필요해지면 실제로 읽히는 항목만 검사
        if subset:
            reject()

    def seen(*_a: object) -> None:
        raise _RootSeen

    parser.StartDoctypeDeclHandler = doctype
    parser.EntityDeclHandler = reject
    parser.StartElementHandler = seen
    try:
        with z.open(info) as f:
            while chunk := f.read(65536):
                parser.Parse(chunk, False)
        parser.Parse(b"", True)
    except (_RootSeen, expat.ExpatError):
        return


def _docx(z: zipfile.ZipFile) -> str:
    """본문 순서대로 문단·표(셀은 ' | '). 콘텐츠 컨트롤(w:sdt)·customXml 안의 문단·표도 같은 순서로(리뷰)."""
    if "word/document.xml" not in z.namelist():
        raise Unsupported("docx")
    body = ET.fromstring(z.read("word/document.xml")).find(f"{_W}body")
    if body is None:
        raise Empty("docx")
    lines: list[str] = []
    _docx_walk(body, lines)
    return "\n".join(lines)


def _docx_walk(node, lines: list[str]) -> None:
    for el in node:
        if el.tag == f"{_W}p":
            lines.append(_wtext(el))
        elif el.tag == f"{_W}tbl":
            for tr in el.iter(f"{_W}tr"):
                cells = [
                    "\n".join(_wtext(p) for p in tc.iter(f"{_W}p")).strip()
                    for tc in tr.iter(f"{_W}tc")
                ]
                lines.append(" | ".join(cells))
        elif el.tag in (f"{_W}sdt", f"{_W}customXml", f"{_W}sdtContent", f"{_W}customXmlPr"):
            _docx_walk(el, lines)  # 안의 문단·표를 같은 규칙으로


def _wtext(p) -> str:
    """문단 글자 — w:tab 은 탭, w:br 은 줄바꿈으로(「이름<tab>값」이 붙지 않게, 리뷰)."""
    out: list[str] = []
    for el in p.iter():
        if el.tag == f"{_W}t":
            out.append(el.text or "")
        elif el.tag == f"{_W}tab":
            out.append("	")
        elif el.tag == f"{_W}br":
            out.append("\n")
    return "".join(out)


def hwpx_sections(z: zipfile.ZipFile) -> list[str]:
    """Contents/section0.xml, section1.xml … 본문 순서대로. 없으면 hwpx 가 아니다. app/convert.py 도 쓴다."""
    sections = sorted(
        (n for n in z.namelist() if n.startswith("Contents/section") and n.endswith(".xml")),
        key=lambda n: (
            int(m.group()) if (m := re.search(r"\d+", n.rsplit("/", 1)[-1])) else 0
        ),  # section10 이 section2 뒤에(리뷰)
    )
    if not sections:
        raise Unsupported("hwpx")
    return sections


def _hwpx(z: zipfile.ZipFile) -> str:
    """섹션 순서대로 문단. 문단은 자기 직속 run 의 글자만 모은다(표 셀 문단은 따로
    잡히므로 두 번 들어가지 않게), `hp:t` 안의 tab·lineBreak 뒤 글자(.tail)도 살린다(리뷰)."""
    lines: list[str] = []
    for sec in hwpx_sections(z):
        root = ET.fromstring(z.read(sec))
        for p in root.iter(f"{_HP}p"):
            parts: list[str] = []
            for t in p.findall(f"{_HP}run/{_HP}t"):
                parts.append(t.text or "")
                for child in t:
                    tag = child.tag.removeprefix(_HP)
                    parts.append("\t" if tag == "tab" else "\n" if tag == "lineBreak" else "")
                    parts.append(child.tail or "")
            line = "".join(parts)
            if not line and p.findall(f"{_HP}run/{_HP}tbl"):
                continue  # 표를 담는 바깥 문단 — 글자가 없으면 빈 줄로 남기지 않는다(셀 문단이 따로 온다)
            lines.append(line)
    return "\n".join(lines)


def _xlsx(data: bytes) -> str:
    """시트마다 「## 시트명」 뒤에 행을 ' | ' 로. 셀 수 상한에서 끊는다(수식은 저장된 값만 — 없으면 빈 칸)."""
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    lines: list[str] = []
    cells = 0
    try:
        for ws in wb.worksheets:
            lines.append(f"## {ws.title}")
            for row in ws.iter_rows(values_only=True):
                if cells > MAX_XLSX_CELLS:
                    lines.append("(셀 상한을 넘어 여기서 끊는다)")
                    return "\n".join(lines)
                cells += len(row)
                if any(v is not None for v in row):
                    lines.append(" | ".join("" if v is None else str(v) for v in row))
    finally:
        wb.close()
    return "\n".join(lines)


def _clean(text: str) -> str:
    """DB·Y.Doc·XML 에 못 들어가는 글자를 지운다 — NUL(Postgres text 가 거절, 보안 리뷰)과 나머지 제어 문자(PDF 가 낼 수
    있다. docx·hwpx 내보내기의 XML 에 못 들어간다), 짝 없는 서로게이트(PDF ToUnicode 의 <D800> — UTF-8 로 못 써 500 이었다,
    리뷰)는 `?` 로. 탭·줄바꿈은 남는다."""
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    return text.encode("utf-8", "replace").decode("utf-8")


def pdf_blocks(data: bytes) -> dict:
    """PDF → 본문 순서의 블록(문단·표) — `pdfwork.py` 를 **별도 프로세스**로 돌린다(README 68). 스레드는 못 끊지만
    프로세스는 죽일 수 있어, 조작된 파일이 MAX_PDF_SECONDS 넘게 CPU 를 붙잡지 못한다(GIL 도 api 와 따로다). 동시에 2개까지.
    돌려주는 모양은 pdfwork 의 docstring. 글자는 `_clean` 을 지난다. app/convert.py 도 쓴다."""
    if not data.startswith(b"%PDF"):
        raise Unsupported("pdf")
    # 시간 상한 하나를 줄 서기와 분석이 나눠 쓴다 — 요청은 끝났는데 줄 선 스레드가 뒤늦게 작업자를 띄우지 않게(Codex 리뷰)
    deadline = time.monotonic() + MAX_PDF_SECONDS
    if not _PDF_SLOTS.acquire(timeout=max(0, MAX_PDF_SECONDS)):
        raise Unsupported("pdf-busy")
    try:
        try:
            proc = subprocess.run(  # noqa: S603 — 인자는 고정, 파일은 표준 입력으로만 간다
                [sys.executable, "-I", str(_PDF_WORKER)],
                input=data,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                # 신뢰불가 입력을 읽는 프로세스에 api 의 비밀(JWT·AI 키·DB 주소)을 물려주지 않는다(리뷰). 윈도는
                # SYSTEMROOT 가 없으면 파이썬이 안 뜬다
                env={k: v for k in ("SYSTEMROOT", "PATH") if (v := os.environ.get(k))},
                timeout=max(0.001, deadline - time.monotonic()),
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise Unsupported("pdf-too-slow") from None
    finally:
        _PDF_SLOTS.release()
    if proc.returncode:
        if proc.returncode != 3:  # 운영에서 OOM(-9)·메모리 상한(1)·형식 오류를 가릴 단서
            log.warning("PDF 작업자 실패 rc=%s size=%s", proc.returncode, len(data))
        raise Unsupported("pdf-encrypted" if proc.returncode == 3 else "pdf")
    if len(proc.stdout) > MAX_PDF_JSON:
        raise Unsupported("pdf-too-large")
    out = json.loads(proc.stdout)

    def tidy(text: str) -> str:
        # pdfminer 는 유니코드로 못 옮긴 글리프를 「(cid:12)」 로 적는다(글꼴에 대응표가 없는 PDF) — 읽을 수 없는 잡음이라 지운다
        return _clean(_CID.sub("", text))

    for block in out["blocks"]:
        if block["t"] == "p":
            block["text"] = tidy(block["text"])
        else:
            for row in block["rows"]:
                for cell in row:
                    cell["text"] = tidy(cell["text"])
    return out


def _pdf(data: bytes) -> str:
    """문단은 한 줄, 표는 행마다 ' | '(docx 와 같은 모양) — AI 가 칸을 구분해 읽는다."""
    out = pdf_blocks(data)
    lines: list[str] = []
    for block in out["blocks"]:
        if block["t"] == "p":
            lines.append(block["text"])
        else:
            lines += [
                " | ".join(c["text"].replace("\n", " ") for c in row) for row in block["rows"]
            ]
    if out["cut"]:
        lines.append(PDF_CUT_NOTE)
    return "\n".join(lines)
