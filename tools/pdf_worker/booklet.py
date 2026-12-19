# -*- coding: utf-8 -*-
"""학교별 유형 문제집 굽기 일꾼 (2026-12-14 대표 승인) — 아이윈브 윈도우 서버에서 PDF 일꾼과 따로 돈다.

  pythonw booklet.py            대기표(booklet_jobs)를 2초마다 보고 pending 을 하나씩 굽는다
  python  booklet.py --job ID   그 작업 하나만 굽고 끝(시험용)

사이트가 booklet_jobs 에 pending(학교·단원·문항 id)을 넣으면: 문항·유형·그림·정답을 읽어 → HTML 로 짜고 →
크롬(playwright)으로 A4 PDF → 저장소 exam-materials/store/booklet/<id>.pdf, 표지·미리보기 그림은 hwpx/store/…
→ 서점 책(store_books) 한 권으로 등록하고 ready. 결제·받기는 서점 책과 같은 길을 쓴다.
- 책 구성: 책 표지 + 차례 + 단원마다(단원 표지·유형 익히기(난이도 5 이하)·연습문제(6 이상)), 책 맨 뒤에 빠른 정답(전 단원)·정답과 해설.
- 유형 = question_types 의 코드(이름·순서는 question_type_defs). 정답 = 해설(미주) 첫 문단. 정답이 안 뽑히는 문항은 싣지 않는다.
- 값은 문항당 50원. 열쇠는 config.json(서버) 또는 저장소의 .env.local(내 PC 시험).
"""
import collections, datetime, html as H, io, json, os, re, sys, time, traceback, urllib.error, urllib.parse, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
PRICE_PER_QUESTION = 50   # 실제 값은 사이트(src/lib/booklet/config.ts)가 맞춘다
SERIES = '학교별 유형 문제집'
SIM_SERIES = '비슷한 기출문제'; SIM_PRICE = 1000; SIM = '비슷한 기출문제'
PUBLISH = os.environ.get('BOOKLET_PUBLISH') != '0'   # 살 수 있게 공개(서점 목록·사이트맵에는 안 뜬다). 시험으로 구울 때만 BOOKLET_PUBLISH=0


def _config():
    p = os.path.join(HERE, 'config.json')
    if os.path.exists(p):
        c = json.load(open(p, encoding='utf-8')); return c['url'].rstrip('/'), c['key']
    for env in (os.path.join(HERE, '..', '..', '.env.local'), r'C:\dev\mathetf\.env.local'):
        if os.path.exists(env):
            e = dict(l.strip().split('=', 1) for l in open(env, encoding='utf-8') if '=' in l and not l.startswith('#'))
            return e['NEXT_PUBLIC_SUPABASE_URL'].strip('"').rstrip('/'), e['SUPABASE_SERVICE_ROLE_KEY'].strip('"')
    raise RuntimeError('열쇠 파일 없음')


U, K = _config()
HD = {'apikey': K, 'Authorization': 'Bearer ' + K}
WORK = os.path.join(HERE, 'work_booklet'); os.makedirs(WORK, exist_ok=True)
LOG = os.path.join(HERE, 'booklet.log')
NAME = os.environ.get('COMPUTERNAME', 'iwinv')
FONT = next((p for p in (os.path.join(HERE, 'PretendardVariable.woff2'), os.path.join(HERE, '..', '..', 'src', 'app', 'PretendardVariable.woff2')) if os.path.exists(p)), '')


def log(*a):
    line = datetime.datetime.now().strftime('%m/%d %H:%M:%S ') + ' '.join(map(str, a))
    with open(LOG, 'a', encoding='utf-8') as f: f.write(line + '\n')
    if sys.stdout and sys.stdout.isatty(): print(line)


def http(method, path, body=None, headers=None, raw=False, timeout=120):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    r = urllib.request.Request(U + path, data=data, method=method, headers={**HD, **(headers or {})})
    with urllib.request.urlopen(r, timeout=timeout) as f:
        t = f.read()
        return t if raw else (json.loads(t) if t.strip() else None)


JSONH = {'Content-Type': 'application/json', 'Prefer': 'return=representation'}
def patch(jid, fields, cond=''): return http('PATCH', f'/rest/v1/booklet_jobs?id=eq.{jid}{cond}', fields, JSONH)
# ───────── 진행률 ─────────
# [12/18 대표] 굽는 동안 카드에 실제 진행률을 보여 준다 — 단계가 바뀔 때와 그림을 받는 동안(1초에 한 번) booklet_jobs.progress 에 적는다.
# 단계별 구간은 아이윈브 서버에서 잰 시간 비중(12/18 87문항 58초: 그림 12%·쪽 짜기 21%·PDF 찍기 19%·다듬기 43%. 내 PC 는 다듬기가 20%로 다르다). 그림 받기(img)와 다듬기(pack)만 낱개로 세어지고
# 나머지는 단계가 끝날 때 오른다 — 화면은 hi(그 단계의 끝)까지 천천히 채운다. 적기에 실패해도 굽기는 그대로 간다(칸이 없는 DB 면 그 뒤로는 적지 않는다).
STAGES = {'load': (2, 5), 'img': (5, 18), 'layout': (18, 38), 'pdf': (38, 56), 'pack': (56, 92), 'save': (92, 94), 'upload': (94, 99)}
_prog = {'at': 0.0, 'stage': None, 'off': False, 'seen': []}
import threading
_prog_lock = threading.Lock()
def progress(jid, stage, done=0, total=0):
    lo, hi = STAGES[stage]; pct = int(lo + (hi - lo) * (done / total if total else 0))
    with _prog_lock:
        now = time.time(); new = stage != _prog['stage']
        if new: _prog['stage'] = stage; _prog['seen'].append((stage, now))
        if _prog['off'] or (not new and now - _prog['at'] < 1.0 and done < total): return
        _prog['at'] = now
    try: http('PATCH', f'/rest/v1/booklet_jobs?id=eq.{jid}&status=eq.working', {'progress': {'pct': pct, 'hi': hi, 'stage': stage, 'done': done, 'total': total}}, {'Content-Type': 'application/json', 'Prefer': 'return=minimal'}, timeout=15)
    except urllib.error.HTTPError as e:
        if e.code == 400: _prog['off'] = True; log('progress 칸이 없어 진행률을 적지 않음')
    except Exception: pass


def fetch_all(job, todo):
    """그림을 8장씩 동시에 받으며 받은 장수를 진행률로 적는다."""
    from concurrent.futures import ThreadPoolExecutor
    n = [0]; lock = threading.Lock(); progress(job['id'], 'img', 0, len(todo))
    def one_img(a):
        fetch_img(*a)
        with lock: n[0] += 1; k = n[0]
        progress(job['id'], 'img', k, len(todo))
    with ThreadPoolExecutor(8) as ex: list(ex.map(one_img, todo))


def rows(table, select, ids, col='id', extra='', size=80):
    out = []
    for i in range(0, len(ids), size):
        out += http('GET', f'/rest/v1/{table}?select={select}&{col}=in.({",".join(ids[i:i + size])}){extra}')
    return out


# ───────── 자료 읽기 ─────────
UNIT_LABEL = {'합성함수와역함수': '합성함수와 역함수', '여러가지방정식': '여러 가지 방정식', '여러가지부등식': '여러 가지 부등식', '순열조합': '순열과 조합',
              '직선의방정식': '직선의 방정식', '원의방정식': '원의 방정식', '도형의이동': '도형의 이동', '절대부등식': '절대부등식', '삼각함수그래프': '삼각함수의 그래프',
              '삼각함수활용': '삼각함수의 활용', '등차등비수열': '등차수열과 등비수열', '수열의합': '수열의 합', '수학적귀납법': '수학적 귀납법', '지수로그함수활용': '지수·로그함수의 활용',
              '함수의극한': '함수의 극한', '함수의연속': '함수의 연속', '미분계수와도함수': '미분계수와 도함수', '도함수의활용': '도함수의 활용', '정적분의활용': '정적분의 활용',
              '수열의극한': '수열의 극한', '여러가지미분법': '여러 가지 미분법', '여러가지적분법': '여러 가지 적분법', '경우의수': '경우의 수', '조건부확률': '조건부확률'}
def short_name(school):
    """책·상품 이름에 쓰는 줄인 학교 이름. 대학 사범대학 부속고는 「동대부가람고」 꼴로(src/lib/booklet/config.ts 와 같은 규칙)."""
    m = re.match(r'^(\S)\S*?대학교사범대학부속(.*)고등학교$', school)
    return f'{m.group(1)}대부{m.group(2)}고' if m else school.replace('등학교', '')

def ulabel(u): return UNIT_LABEL.get(u, u)

WORDS = ('alpha beta gamma delta theta pi omega sigma lambda mu rho phi epsilon times div leq geq neq infty cdots cdot in notin subset cup cap angle '
         'sin cos tan log ln lim').split()
def eq2tex(s):
    """한글 수식 → LaTeX. 정답 줄에 나오는 꼴만(분수·근호·첨자·그리스 문자·괄호)."""
    s = s.replace('`', ' ').replace('~', ' ').replace('&lt;', '<').replace('&gt;', '>')
    s = re.sub(r'(?<![A-Za-z])(it|rm|bold)(?![A-Za-z])', ' ', s)
    s = s.replace('+-', r'\pm ').replace('-+', r'\mp ').replace('!=', r'\neq ').replace('<=', r'\leq ').replace('>=', r'\geq ')
    s = re.sub(r'(?i)(?<![A-Za-z\\])left\s*\{', lambda m: '\\left\\\u27ea', s); s = re.sub(r'(?i)(?<![A-Za-z\\])right\s*\}', lambda m: '\\right\\\u27eb', s)
    s = re.sub(r'(?i)(?<![A-Za-z\\])(left|right)(?![A-Za-z])', lambda m: '\\' + m.group(1).lower(), s)
    s = re.sub(r'(?<![A-Za-z\\])(le|ge)(?![A-Za-z])', lambda m: '\\' + m.group(1) + ' ', s)
    for w in WORDS: s = re.sub(r'(?<![A-Za-z\\])' + w + r'(?![A-Za-z])', lambda m, w=w: '\\' + w + ' ', s)
    s = re.sub(r'sqrt\s*(\d+|[A-Za-z])(?![A-Za-z{])', lambda m: 'sqrt{' + m.group(1) + '}', s)      # 중괄호 없는 근호(sqrt5)
    for _ in range(10):
        t = re.sub(r'sqrt\s*\{([^{}]*)\}', lambda m: '\\sqrt\u27e8' + m.group(1) + '\u27e9', s)
        t = re.sub(r'(?<![A-Za-z\\])bar\s*\{([^{}]*)\}', lambda m: '\\overline\u27e8' + m.group(1) + '\u27e9', t)
        t = re.sub(r'\{([^{}]*)\}\s*over\s*\{([^{}]*)\}', lambda m: '\\dfrac\u27e8' + m.group(1) + '\u27e9\u27e8' + m.group(2) + '\u27e9', t)
        t = re.sub(r'([\^_])\s*\{([^{}]*)\}', lambda m: m.group(1) + '\u27e8' + m.group(2) + '\u27e9', t)
        if t == s: break
        s = t
    s = s.replace('\u27e8', '{').replace('\u27e9', '}').replace('\u27ea', '{').replace('\u27eb', '}')
    # 행렬·경우 나눔(한글 수식: 행은 #, 칸은 &) — 가장 안쪽부터
    env = {'pmatrix': 'pmatrix', 'bmatrix': 'bmatrix', 'dmatrix': 'vmatrix', 'matrix': 'matrix', 'cases': 'cases'}
    for _ in range(6):
        t = re.sub(r'(?<![A-Za-z\\])(pmatrix|bmatrix|dmatrix|matrix|cases)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}',
                   lambda m: '\\begin{%s}%s\\end{%s}' % (env[m.group(1)], m.group(2).replace('#', ' ' + chr(92) * 2 + ' '), env[m.group(1)]), s)
        if t == s: break
        s = t
    return re.sub(r'\s+', ' ', s).strip()


def answer_of(xml):
    """해설(미주) 첫 문단 = 정답. (보여 줄 HTML, 폭 어림값) 또는 None."""
    i = (xml or '').find('<ENDNOTE')
    if i < 0: return None
    m = re.search(r'<P[ >].*?</P>', xml[i:i + 20000], flags=re.S)
    if not m: return None
    out = ''; n = 0
    for a, b in re.findall(r'<SCRIPT>(.*?)</SCRIPT>|<CHAR[^>]*>(.*?)</CHAR>', m.group(0), flags=re.S):
        if a:
            tex = eq2tex(H.unescape(a)); out += f'<span class="m">{H.escape(tex)}</span>'; n += len(re.sub(r'\\[a-z]+|[{} ^_]', '', tex)) + 1.5 * len(re.findall(r'\\(?:sqrt|d?frac|pm|le|ge|ne|times)', tex))
        else:
            t = H.unescape(re.sub(r'<[^>]+>', '', b)).strip()
            out += re.sub('([\u2460-\u2464])', r'<span class="c">\1</span>', H.escape(t)); n += len(t) * 1.6
    return (out, n) if re.sub(r'<[^>]+>', '', out).strip() else None


def fetch_img(url, path):
    if os.path.exists(path): return
    for k in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=60) as r: raw = r.read()
            open(path, 'wb').write(raw); return
        except Exception:
            if k == 2: raise
            time.sleep(1.5)


def type_names():
    p = os.path.join(HERE, 'type_names.json')
    return json.load(open(p, encoding='utf-8')) if os.path.exists(p) else {}
ETC = '그 밖의 유형'


def load(job, imgdir):
    seq = 0
    ids = job['question_ids']
    from concurrent.futures import ThreadPoolExecutor
    qs = {r['id']: r for r in rows('questions', 'id,year,semester,question_number,difficulty,unit,key_concepts', ids)}
    names = type_names()
    units = [u for u in job['units'] if any(q['unit'] == u for q in qs.values())]
    url = {}
    for r in rows('question_images', 'question_id,original_bin_id,data', ids, col='question_id', extra='&original_bin_id=like.AUTO_*'):
        url[(r['question_id'], 'Q' if r['original_bin_id'].startswith('AUTO_Q') else 'S')] = r['data']
    ans = {}
    with ThreadPoolExecutor(4) as ex:
        for part in ex.map(lambda c: rows('questions', 'id,content_xml', c, size=6), [ids[i:i + 6] for i in range(0, len(ids), 6)]):
            for r in part: ans[r['id']] = answer_of(r['content_xml'])
    todo = []
    dropped = []; book = []
    for u in units:
        items = []
        for q in qs.values():
            if q['unit'] != u: continue
            d = int(q['difficulty']) if str(q['difficulty']).isdigit() else None
            if d is None or not ans.get(q['id']) or (q['id'], 'Q') not in url: dropped.append(q['id']); continue
            sem = q['semester'] or ''
            item = dict(id=q['id'], d=d, tags=q.get('key_concepts') or [], year=str(q['year']), n=q['question_number'], exam=(str(q['year']), sem), src=f"{q['year']} {sem[:3]} {sem[3:]} {q['question_number']}번",
                        ans=ans[q['id']], img=os.path.join(imgdir, q['id'][:13] + '_Q.webp'), sol=None)
            todo.append((url[(q['id'], 'Q')], item['img']))
            if (q['id'], 'S') in url:
                item['sol'] = os.path.join(imgdir, q['id'][:13] + '_S.webp'); todo.append((url[(q['id'], 'S')], item['sol']))
            items.append(item)
        if not items: continue
        # 유형: 그 단원에서 3문항 이상 나온 태그 가운데 가장 좁은 것. 3문항이 안 되는 유형은 「그 밖의 유형」으로 모은다.
        items.sort(key=lambda q: (q['exam'], q['n']))
        freq = collections.Counter(t for q in items for t in q['tags']); first = {}
        for i, q in enumerate(items):
            for t in q['tags']: first.setdefault(t, i)
        for q in items:
            ok = [t for t in q['tags'] if freq[t] >= 3]
            q['type'] = min(ok, key=lambda t: (freq[t], first[t])) if ok else (max(q['tags'], key=lambda t: (freq[t], -first[t])) if q['tags'] else ETC)
        cnt = collections.Counter(q['type'] for q in items)
        for q in items:
            if cnt[q['type']] < 3 and len(cnt) > 3: q['type'] = ETC
        keys = sorted(set(q['type'] for q in items), key=lambda t: (t == ETC, min(i for i, q in enumerate(items) if q['type'] == t)))
        pos = {t: i for i, t in enumerate(keys)}; nice = lambda t: names.get(t) or t.lstrip('#')
        for q in items: q['tord'] = pos[q['type']]; q['type'] = nice(q['type'])
        order = [nice(t) for t in keys]
        skey = lambda q: (q['tord'], q['d'], q['exam'], q['n'])
        low = sorted([q for q in items if q['d'] <= 5], key=skey); high = sorted([q for q in items if q['d'] >= 6], key=skey)
        for q in low + high: q['no'] = seq = seq + 1          # 번호는 책 전체 연번
        book.append(dict(unit=u, qs=items, low=low, high=high, order=order))
    fetch_all(job, todo)
    return book, dropped


# ───────── 판짜기 ─────────
PW, PH, ML, MT, MB, GAP = 210, 297, 19, 27, 22, 11
CW = (PW - 2 * ML - GAP) / 2; CH = PH - MT - MB; BAND = 34
def sem_label(sem):
    sem = sem or ''
    return f'{sem[:3]} {sem[3:]}' if re.match(r'^\d학기(중간|기말)$', sem) else sem

def load_similar(job, imgdir):
    """kind=similar: question_ids = 원래 시험 문항 순서대로 고른 다른 학교 기출, units = 원래 시험의 문항 번호(글자). 번호를 그대로 쓴다."""
    from concurrent.futures import ThreadPoolExecutor
    ids = job['question_ids']; nos = job.get('units') or []
    qs = {r['id']: r for r in rows('questions', 'id,school,year,semester,question_number,difficulty,unit', ids)}
    url = {}
    for r in rows('question_images', 'question_id,original_bin_id,data', ids, col='question_id', extra='&original_bin_id=like.AUTO_*'):
        url[(r['question_id'], 'Q' if r['original_bin_id'].startswith('AUTO_Q') else 'S')] = r['data']
    ans = {}
    with ThreadPoolExecutor(4) as ex:
        for part in ex.map(lambda c: rows('questions', 'id,content_xml', c, size=6), [ids[i:i + 6] for i in range(0, len(ids), 6)]):
            for r in part: ans[r['id']] = answer_of(r['content_xml'])
    todo = []; dropped = []; items = []
    for i, qid in enumerate(ids):
        q = qs.get(qid); d = int(q['difficulty']) if q and str(q['difficulty']).isdigit() else None
        if not q or d is None or not ans.get(qid) or (qid, 'Q') not in url: dropped.append(qid); continue
        no = int(nos[i]) if i < len(nos) and str(nos[i]).isdigit() else i + 1
        item = dict(id=qid, d=d, tags=[], year=str(q['year']), n=q['question_number'], exam=(q['school'], str(q['year']), q['semester']), type=None, no=no, unit=ulabel(q['unit'] or ''),
                    src=f"{short_name(q['school'] or '')} {q['year']} {sem_label(q['semester'])} {q['question_number']}번",
                    ans=ans[qid], img=os.path.join(imgdir, qid[:13] + '_Q.webp'), sol=None)
        todo.append((url[(qid, 'Q')], item['img']))
        if (qid, 'S') in url: item['sol'] = os.path.join(imgdir, qid[:13] + '_S.webp'); todo.append((url[(qid, 'S')], item['sol']))
        items.append(item)
    fetch_all(job, todo)
    return ([dict(unit=SIM, qs=items, low=items, high=[], order=[])] if items else []), dropped

def exam_label(job):
    """원래 시험 이름: 「2025 2학기 기말」."""
    try:
        e = http('GET', f"/rest/v1/exam_materials?id=eq.{job['exam_id']}&select=exam_year,semester,exam_type")[0]
        return f"{e['exam_year']} {e['semester']}학기 {(e['exam_type'] or '').replace('고사', '')}".strip()
    except Exception: return ''

def img_h(path, w):
    from PIL import Image
    im = Image.open(path); return im.height * w / im.width
def split_tall(path, limit_mm, w=CW):
    from PIL import Image
    import numpy as np
    im = Image.open(path).convert('L'); a = np.asarray(im); Hh = a.shape[0]; per = w / im.width
    lim = int(limit_mm / per); out = []; y0 = 0; blank = (a > 245).all(axis=1)
    while Hh - y0 > lim:
        y = y0 + lim
        while y > y0 + lim * 0.5 and not blank[y]: y -= 1
        if not blank[y]: y = y0 + lim
        out.append((y0, y)); y0 = y
    out.append((y0, Hh))
    return [(a_, (b_ - a_) * per, per) for a_, b_ in out]


MIN_SPACE = 22          # 한 열에 두 문제를 넣을 때 문제마다 보장하는 풀이 공간(mm)
SECTION_CLASS = {SIM: 'b-type', '유형 익히기': 'b-type', '연습문제': 'b-prac', '빠른 정답': 'b-quick', '정답과 해설': 'b-sol'}
class Flow:
    def __init__(self, section, title, sub):
        self.pages = []; self.section = section; self.new_page(BAND)
        self.pages[-1]['html'].append(f'<div class="band {SECTION_CLASS[section]}" style="left:{ML}mm;top:{MT}mm;width:{PW - 2 * ML}mm"><h2>{title}</h2><p>{sub}</p></div>')
    def new_page(self, top): self.pages.append({'section': self.section, 'top': top, 'html': []}); self.col = 0; self.y = top
    def room(self): return CH - self.pages[-1]['top']
    def place(self, h, fn):
        page = self.pages[-1]
        if self.y + h > CH + 0.5 and self.y > page['top'] + 0.5:
            if self.col == 0: self.col = 1; self.y = page['top']
            else: self.new_page(0); page = self.pages[-1]
        page['html'].append(fn(ML + self.col * (CW + GAP), MT + self.y)); self.y += h
        return len(self.pages) - 1


def build(job, book, workdir):
    school = job['school']; short = short_name(school); g = job.get('grade') or ''
    # [12/19] 과목으로 만든 문제집(/booklet)은 grade 칸에 과목 이름이 온다 — 그대로 표지·책 이름에 쓴다
    grade = f'{g[1:]}학년' if re.fullmatch(r'고[1-3]', g) else g
    rel = lambda p: os.path.relpath(p, workdir).replace('\\', '/')
    sim = job.get('kind') == 'similar'; P0 = 2 if sim else 3; ex_name = f"{short} {job.get('_exam', '')}".strip()          # 비슷한 기출문제는 차례·단원 표지가 없다
    esc = H.escape

    def q_html(q):
        bar = ''.join(f'<i class="{"on" if k <= q["d"] else ""}"></i>' for k in range(1, 10))
        return (f'<div class="q"><div class="qm"><b class="qn">{q["no"]}</b><span class="src">{esc(q["src"])}</span>'
                f'<span class="lv"><span class="lt">난이도 {q["d"]}</span><span class="bar">{bar}</span></span></div>'
                f'<img src="{rel(q["img"])}" style="width:{CW}mm"></div>')

    def flow_q(f, items, tno, prac, type_page, base, allq):
        """한 열에 최대 두 문제. 들어갈 문제를 먼저 정하고, 남는 높이를 똑같이 나눠 풀이 공간으로 준다."""
        cur = None; first = {}; ents = []
        for q in items:
            head = ''
            if q['type'] != cur:
                cur = q['type']; n = sum(1 for x in allq if x['type'] == cur)
                meta = (f'{type_page[cur]}쪽에서 익힘' if cur in type_page else '연습문제만') if prac else f'4년간 {n}문제'
                head = f'<div class="th{" prac" if prac else ""}"><em>유형 {tno[cur]}</em><strong class="{'s' if len(cur) > 11 else ''}">{esc(cur)}</strong><span>{meta}</span></div>'
            ents.append((q, head, (15 if head else 0) + 11 + img_h(q['img'], CW)))
        k = 0
        while k < len(ents):
            page = f.pages[-1]; fresh = f.y <= page['top'] + 0.5
            room = f.room() if (fresh or f.col == 0) else CH          # 다음에 채울 열의 높이
            grp = [ents[k]]
            if k + 1 < len(ents) and ents[k][2] + ents[k + 1][2] + 2 * MIN_SPACE <= room: grp.append(ents[k + 1])
            spare = max(0, room - sum(e[2] for e in grp)) / len(grp)
            for q, head, need in grp:
                h = min(room, need + spare)
                idx = f.place(h, lambda x, y, q=q, head=head: f'<div class="item" style="left:{x}mm;top:{y}mm;width:{CW}mm">{head}{q_html(q)}</div>')
                if head: first[q['type']] = base + idx
            k += len(grp)
        return first

    pill = lambda q: q['ans'][0] if q['ans'][1] <= 16 else '풀이 끝에'  # 긴 정답은 알약에 넣지 않는다(넘치면 크롬이 책 전체를 줄여 찍는다)
    def q_row(q):
        """빠른 정답 한 줄(번호 + 정답)과 어림 높이(mm). 긴 정답은 줄이 바뀐다."""
        a, n = q['ans']; lines = max(1, int((n + 27) // 28))
        return f'<div class="qr"><b>{q["no"]}</b><span>{a}</span></div>', 7.5 + (lines - 1) * 5.7 + (3.6 if 'frac' in a else 0)

    pages = []; toc = []; cover_units = []; samples = {}; backs = []
    for k, b in enumerate(book, 1):
        unit, label, qs, low, high, order = b['unit'], (ex_name if sim else ulabel(b['unit'])), b['qs'], b['low'], b['high'], b['order']
        tno = {t: i for i, t in enumerate(order, 1)}; start = len(pages) + P0 - (1 if sim else 0); body = []; type_page = {}; prac_start = None
        if low:
            f1 = Flow(SIM, SIM, f'{ex_name} 시험과 같은 순서로 {len(low)}문제. 번호는 원래 시험의 문항 번호입니다') if sim else Flow('유형 익히기', '유형 익히기', f'난이도 5 이하 {len(low)}문제를 유형별로, 쉬운 문제부터')
            type_page = flow_q(f1, low, tno, False, {}, start + 1, qs); body += f1.pages
        if high:
            prac_start = start + 1 + len(body)
            f2 = Flow('연습문제', '연습문제', f'난이도 6 이상 {len(high)}문제, 유형 순서대로')
            flow_q(f2, high, tno, True, type_page, prac_start, qs); body += f2.pages
        f3 = Flow('정답과 해설', '정답과 해설', f'{len(qs)}문제, 문제 번호 순서' if sim else f'{label} {len(qs)}문제, 문제 번호 순서')
        for q in low + high:
            if not q['sol']:
                f3.place(13, lambda x, y, q=q: f'<div class="item" style="left:{x}mm;top:{y}mm;width:{CW}mm"><div class="sh"><b>{q["no"]}</b><span>{esc(q["src"])}</span><em>정답 {pill(q)}</em></div></div>'); continue
            for j, (y0, hmm, per) in enumerate(split_tall(q['sol'], CH - BAND - 13)):
                def fn(x, y, q=q, j=j, y0=y0, hmm=hmm, per=per):
                    tag = '<span>이어서</span>' if j else f'<span>{esc(q["src"])}</span><em>정답 {pill(q)}</em>'
                    return (f'<div class="item" style="left:{x}mm;top:{y}mm;width:{CW}mm"><div class="sh"><b>{q["no"]}</b>{tag}</div>'
                            f'<div style="height:{hmm}mm;overflow:hidden"><img src="{rel(q["sol"])}" style="width:{CW}mm;margin-top:-{y0 * per}mm"></div></div>')
                f3.place(hmm + 13, fn)
        if not sim:
            n_ex = len({q['exam'] for q in qs})
            tc = [(t, sum(1 for q in low if q['type'] == t), sum(1 for q in high if q['type'] == t)) for t in order]
            rest_n = 0
            if len(tc) > 11:
                keep = set(t for t, a, c in sorted(tc, key=lambda x: -(x[1] + x[2]))[:10]); rest = [x for x in tc if x[0] not in keep]
                rest_n = len(rest); tc = [x for x in tc if x[0] in keep] + [(f'그 밖의 유형 {len(rest)}개', sum(x[1] for x in rest), sum(x[2] for x in rest))]
            mxt = max(a + c for _, a, c in tc)
            tbar = ''.join(f'<div class="rw"><b>{esc(nm)}</b><div class="tr"><span style="width:{(a + c) / mxt * 100}%"><i style="width:{c / (a + c) * 100}%"></i></span></div><em>{a + c}문항</em></div>' for nm, a, c in tc)
            tiles = (f'<div class="tile"><span>유형 익히기</span><b>{len(low)}문항</b><i>{start + 1}쪽</i></div>' if low else '<div class="tile off"><span>유형 익히기</span><b>없음</b><i>난이도 5 이하가 없습니다</i></div>')
            tiles += f'<div class="tile"><span>연습문제</span><b>{len(high)}문항</b><i>{prac_start}쪽</i></div>' if high else '<div class="tile off"><span>연습문제</span><b>없음</b><i>난이도 6 이상이 없습니다</i></div>'
            tiles += f'<div class="tile"><span>빠른 정답</span><b>__QUICK{k}__쪽</b><i>채점용</i></div><div class="tile"><span>정답과 해설</span><b>__SOL{k}__쪽</b><i>풀이 전체</i></div>'
            pages.append(('raw', f"""<div class="page ucover"><div class="chips"><span class="chip">{k}단원</span><span class="chip g">{esc(short)} {grade}</span></div><h1 class="{'long' if len(label) > 7 else ''}">{esc(label)}</h1>
<p class="lead">지난 4년 동안 {n_ex}번의 시험에 {len(qs)}문항이 나왔습니다.</p><div class="tiles">{tiles}</div>
<div class="card"><h2>유형별 출제 비중</h2>{tbar}<p class="cap">진한 부분은 난이도 6 이상(연습문제)의 비중입니다.</p></div></div>""", label, k))
        if 'type' not in samples and low: samples['type'] = start + 1
        if 'prac' not in samples and high: samples['prac'] = prac_start
        for p in body: pages.append(('body', p, label, k))
        backs.append((k, label, low, high, f3.pages))
        toc.append(dict(k=k, unit=label, n=len(qs), low=len(low), high=len(high), types=len(order), start=start, first=start + 1, prac=prac_start, quick=None, sol=None))
        cover_units.append((label, len(qs), len(low), len(high)))

    # 정답은 전부 책 뒤로: 빠른 정답(전 단원) → 정답과 해설(단원 순서)
    tot = sum(u[1] for u in cover_units); fill = {}; qpages = []; qs_ = dict(col=0, used=0, cap=0)
    def q_put(html, h, keep=0):          # 두 단으로 흘린다: 왼쪽 단 → 오른쪽 단 → 다음 쪽. keep = 바로 뒤에 붙어야 하는 높이
        if not qpages or qs_['used'] + h + keep > qs_['cap']:
            if qpages and qs_['col'] == 0: qs_['col'] = 1
            else:
                first = not qpages; qpages.append({'section': '빠른 정답', 'top': BAND if first else 0, 'first': first, 'cols': [[], []]})
                qs_['col'] = 0; qs_['cap'] = CH - (BAND if first else 0) - 8
            qs_['used'] = 0
        qpages[-1]['cols'][qs_['col']].append(html); qs_['used'] += h
    for k, label, low, high, _ in backs:
        its = low + high; rng = f'{its[0]["no"]}~{its[-1]["no"]}번'
        rws = [q_row(q) for q in low + high]
        q_put(f'<h3>{esc(label) if sim else str(k) + ". " + esc(label)}<i>{rng}</i></h3>', 20, keep=rws[0][1]); fill[f'__QUICK{k}__'] = str(len(pages) + P0 + len(qpages) - 1)
        for html, h in rws: q_put(html, h)
    for qp in qpages:
        band = f'<div class="band b-quick" style="left:{ML}mm;top:{MT}mm;width:{PW - 2 * ML}mm"><h2>빠른 정답</h2><p>{"" if sim else "전체 "}{tot}문제. 채점부터 하고, 틀린 문제만 뒤쪽 해설을 보세요.</p></div>' if qp['first'] else ''
        qp['html'] = [band + ''.join(f'<div class="quick" style="left:{ML + c * (CW + GAP)}mm;top:{MT + qp["top"]}mm;width:{CW}mm">{"".join(rows_)}</div>' for c, rows_ in enumerate(qp['cols']))]
        pages.append(('body', qp, ex_name if sim else '전체 단원', None))
    samples['quick'] = len(pages) + P0 - len(qpages)
    for k, label, low, high, sol_pages in backs:
        fill[f'__SOL{k}__'] = str(len(pages) + P0)
        for p in sol_pages: pages.append(('body', p, label, k))
    for t in toc: t['quick'] = int(fill[f'__QUICK{t["k"]}__']); t['sol'] = int(fill[f'__SOL{t["k"]}__'])
    mxu = max(u[1] for u in cover_units)
    years = sorted({q['year'] for b in book for q in b['qs']}); yr = f'{years[0]}~{years[-1]}' if len(years) > 1 else years[0]
    ubar = ''.join(f'<div class="rw"><b>{esc(u)}</b><div class="tr"><span style="width:{n / mxu * 100}%"><i style="width:{c / n * 100}%"></i></span></div><em>{n}문항</em></div>' for u, n, a, c in cover_units)
    small = ' s' if len(toc) > 4 else ''
    toc_rows = ''.join(f'<div class="trow{small}"><b class="k">{t["k"]}</b><div class="u"><b>{esc(t["unit"])}</b><span>유형 {t["types"]}개, 유형 익히기 {t["low"]}문항, 연습문제 {t["high"]}문항</span></div>'
                       f'<dl><div><dt>단원 표지</dt><dd>{t["start"]}</dd></div><div><dt>유형 익히기</dt><dd>{t["first"] if t["low"] else "없음"}</dd></div><div><dt>연습문제</dt><dd>{t["prac"] or "없음"}</dd></div><div><dt>빠른 정답</dt><dd>{t["quick"]}</dd></div><div><dt>정답과 해설</dt><dd>{t["sol"]}</dd></div></dl></div>' for t in toc)
    how = '' if len(toc) > 5 else """<div class="how"><h2>이 책을 보는 법</h2><ul>
<li><b>유형 익히기</b>는 난이도 5 이하 문제를 유형별로 모았습니다. 유형 이름 옆 숫자는 4년 동안 그 유형이 나온 문제 수입니다.</li>
<li><b>연습문제</b>는 난이도 6 이상입니다. 유형 이름 옆에 그 유형을 앞에서 익힌 쪽을 적었습니다.</li>
<li><b>빠른 정답</b>과 <b>정답과 해설</b>은 책 맨 뒤에 모았습니다. 먼저 채점하고, 틀린 문제만 해설에서 찾아 보세요. 번호는 책 전체에 걸쳐 이어집니다.</li>
</ul></div>"""
    ctitle = school if len(school) <= 10 else short + '등학교'          # 긴 학교 이름은 표지에서 줄인 이름으로
    out = [f"""<div class="page cover"><div class="logo">Σ 수학ETF</div><div class="chips"><span class="chip">{grade}</span><span class="chip">{tot}문항</span><span class="chip g">{yr} 기출</span></div>
<h1 class="{'long' if len(ctitle) > 8 else ''}">{esc(ctitle)}<br>유형 문제집</h1><p class="lead">우리 학교가 낸 문제를 유형별로 다시 묶었습니다.<br>빠른 정답과 해설이 함께 들어 있습니다.</p>
<div class="card"><h2>단원별 문항 수</h2>{ubar}<p class="cap">진한 부분은 난이도 6 이상(연습문제)의 비중입니다.</p></div></div>""",
           f"""<div class="page contents"><h1>차례</h1>{toc_rows}{how}<div class="pn">2</div></div>"""]
    if sim:
        allq = book[0]['qs']; uc = collections.Counter(q['unit'] for q in allq); mxs = max(uc.values()); sch = len({q['exam'][0] for q in allq})
        sbar = ''.join(f'<div class="rw"><b>{esc(u)}</b><div class="tr"><span style="width:{n / mxs * 100}%"></span></div><em>{n}문항</em></div>' for u, n in uc.most_common(8))
        out = [f"""<div class="page cover"><div class="logo">Σ 수학ETF</div><div class="chips"><span class="chip">{grade}</span><span class="chip">{tot}문항</span><span class="chip g">{esc(job.get('_exam', ''))}</span></div>
<h1 class="{'long' if len(ctitle) > 8 else ''}">{esc(ctitle)}<br>비슷한 기출문제</h1><p class="lead">이 시험의 문항마다 가장 비슷한 다른 학교 기출문제를 한 문제씩 골랐습니다.<br>번호는 원래 시험의 문항 번호와 같고, 빠른 정답과 해설은 맨 뒤에 있습니다.</p>
<div class="card"><h2>단원별 문항 수</h2>{sbar}<p class="cap">{sch}개 학교·모의고사의 기출에서 골랐습니다.</p></div></div>"""]
    for i, (kind, p, label, k) in enumerate(pages, P0):
        if kind == 'raw':
            for a, b in fill.items(): p = p.replace(a, b)
            out.append(p); continue
        side = 'r' if i % 2 else 'l'
        tab = f'<div class="tab" style="top:{50 + ((k - 1) % 7) * 30}mm"><b>{k}</b><span>{esc(label[:6])}</span></div>' if k and not sim else ''
        rule = '' if p['top'] is None else f'<div class="rule" style="left:{PW / 2}mm;top:{MT + p["top"]}mm;height:{CH - p["top"]}mm"></div>'
        out.append(f'<div class="page body {SECTION_CLASS[p["section"]]}-page {side}">{tab}<div class="head"><b>{esc(label)}</b><span>{p["section"]}</span></div>'
                   f'{rule}{"".join(p["html"])}<div class="pn">{i}</div><div class="fn">{esc(ex_name + " 비슷한 기출문제" if sim else short + " " + grade + " 유형 문제집")}</div></div>')
    kx = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/'
    font = 'file:///' + os.path.abspath(FONT).replace('\\', '/')
    doc = (f'<!doctype html><html lang="ko"><head><meta charset="utf-8"><link rel="stylesheet" href="{kx}katex.min.css"><script src="{kx}katex.min.js"></script><style>{CSS.replace("__FONT__", font)}</style></head><body>{"".join(out)}'
           "<script>document.querySelectorAll('.m').forEach(function(e){try{katex.render(e.textContent,e,{throwOnError:true})}catch(x){e.className='mx';e.textContent='해설 참조'}});document.body.dataset.ok='1'</script></body></html>")
    info = dict(kind='similar' if sim else 'booklet', exam=job.get('_exam', ''), school=school, short=short, grade=grade, total=tot, low=sum(u[2] for u in cover_units), high=sum(u[3] for u in cover_units), units=[u[0] for u in cover_units], years=yr, samples=samples, toc=toc)
    return doc, info


CSS = r"""
@font-face { font-family: PV; src: url('__FONT__') format('woff2'); font-weight: 100 900; }
@page { size: 210mm 297mm; margin: 0; }
:root { --t: #1e7b75; --m: #e6f3f1; --z: #f4f6f8; --s: #6b7684; --k: #1c2430; --l: #e3e7ec; }
* { box-sizing: border-box; }
body { margin: 0; font-family: PV, "Malgun Gothic", sans-serif; color: var(--k); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { position: relative; width: 210mm; height: 297mm; overflow: hidden; contain: strict; page-break-after: always; background: #fff; }
img { display: block; }
.chips { display: flex; gap: 2.4mm; } .chip { padding: 2.2mm 5mm; border-radius: 99mm; background: var(--m); color: var(--t); font-size: 11pt; font-weight: 800; } .chip.g { background: #e7eaee; color: #47515e; }
.cover { background: var(--z); padding: 20mm; } .cover .logo { font-size: 15pt; font-weight: 900; color: var(--t); } .cover .chips { margin-top: 30mm; }
.cover h1 { margin: 7mm 0 0; font-size: 60pt; font-weight: 900; letter-spacing: -.04em; line-height: 1.12; } .cover h1.long { font-size: 44pt; } .lead { margin: 6mm 0 0; font-size: 13.5pt; line-height: 1.7; color: var(--s); }
.card { position: absolute; left: 20mm; right: 20mm; bottom: 22mm; background: #fff; border-radius: 9mm; padding: 10mm 11mm 9mm; } .card h2 { margin: 0 0 6mm; font-size: 15pt; font-weight: 900; letter-spacing: -.02em; } .card .cap { margin: 5mm 0 0; font-size: 8.5pt; color: var(--s); }
.rw { display: grid; grid-template-columns: 66mm 1fr 19mm; column-gap: 3mm; align-items: center; height: 9.5mm; font-size: 11.5pt; } .rw b { font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .rw em { font-style: normal; text-align: right; font-weight: 800; }
.tr { height: 3.4mm; border-radius: 99mm; background: var(--m); } .tr span { display: flex; justify-content: flex-end; height: 100%; border-radius: 99mm; background: #3aada9; overflow: hidden; } .tr i { display: block; height: 100%; background: var(--t); }
.ucover { background: var(--z); padding: 26mm 20mm; } .ucover h1 { margin: 7mm 0 0; font-size: 70pt; font-weight: 900; letter-spacing: -.045em; white-space: nowrap; } .ucover h1.long { font-size: 50pt; }
.tiles { margin-top: 13mm; display: grid; grid-template-columns: repeat(4, 1fr); gap: 3.4mm; } .tile { background: #fff; border-radius: 6mm; padding: 5.4mm 5.6mm 5mm; } .tile span { font-size: 9.5pt; font-weight: 700; color: var(--s); } .tile b { display: block; margin-top: .6mm; font-size: 21pt; font-weight: 900; color: var(--t); letter-spacing: -.03em; } .tile i { display: block; margin-top: .8mm; font-style: normal; font-size: 9pt; font-weight: 700; color: var(--k); } .tile.off b { color: #a9b1bc; } .tile.off i { font-weight: 500; color: var(--s); font-size: 7.5pt; }
.contents { background: var(--z); padding: 26mm 20mm; } .contents h1 { margin: 0 0 12mm; font-size: 40pt; font-weight: 900; letter-spacing: -.04em; }
.trow { display: grid; grid-template-columns: 15mm 1fr; column-gap: 2mm; background: #fff; border-radius: 7mm; padding: 7mm 9mm 6.4mm; margin-bottom: 4mm; } .trow .k { grid-row: 1 / 3; font-size: 30pt; font-weight: 900; color: var(--t); line-height: 1; }
.trow .u b { display: block; font-size: 18pt; font-weight: 900; letter-spacing: -.03em; } .trow .u span { display: block; margin-top: .8mm; font-size: 9.5pt; color: var(--s); }
.trow dl { margin: 5mm 0 0; display: grid; grid-template-columns: repeat(5, 1fr); gap: 2mm; } .trow dl div { background: var(--z); border-radius: 3mm; padding: 2.4mm 3.4mm; } .trow dt { font-size: 8pt; font-weight: 700; color: var(--s); } .trow dd { margin: .4mm 0 0; font-size: 13pt; font-weight: 900; }
.trow.s { padding: 4.6mm 8mm 4.2mm; margin-bottom: 2.6mm; border-radius: 5mm; } .trow.s .k { font-size: 22pt; } .trow.s .u b { font-size: 14pt; } .trow.s .u span { font-size: 8.5pt; } .trow.s dl { margin-top: 2.6mm; } .trow.s dl div { padding: 1.4mm 3mm; } .trow.s dt { font-size: 7pt; } .trow.s dd { font-size: 11pt; }
.how { position: absolute; left: 20mm; right: 20mm; bottom: 22mm; } .how h2 { margin: 0 0 3mm; font-size: 13pt; font-weight: 900; } .how ul { margin: 0; padding-left: 5mm; font-size: 10pt; line-height: 1.8; color: #3a4350; } .how b { color: var(--k); }
.item { position: absolute; } .q img { display: block; } .qn { flex: none; margin-right: 2.6mm; font-size: 16pt; font-weight: 900; color: var(--t); line-height: 1; letter-spacing: -.03em; }
.qm { display: flex; align-items: baseline; height: 7mm; margin-bottom: 2.4mm; padding-bottom: 1.6mm; border-bottom: .25mm solid var(--m); font-size: 7.5pt; color: var(--s); }
.lv { margin-left: auto; display: flex; align-items: center; gap: 1.5mm; } .bar { display: inline-flex; gap: .35mm; } .bar i { display: block; width: 1.5mm; height: 2.4mm; border-radius: 1mm; background: var(--m); } .bar i.on { background: var(--t); }
.th { display: flex; align-items: center; gap: 2.4mm; height: 10mm; margin-bottom: 5mm; white-space: nowrap; overflow: hidden; } .th em { flex: none; font-style: normal; padding: 1.2mm 3.6mm; border-radius: 99mm; background: var(--t); color: #fff; font-size: 8.5pt; font-weight: 800; } .th strong { font-size: 11pt; font-weight: 900; letter-spacing: -.03em; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; } .th strong.s { font-size: 9.5pt; white-space: normal; word-break: keep-all; line-height: 1.18; text-overflow: clip; max-height: 10mm; } .th span { flex: none; font-size: 8pt; font-weight: 800; color: var(--t); } .th.prac em { background: var(--k); }
.band { position: absolute; height: 25mm; background: var(--z); border-radius: 7mm; padding: 4.6mm 8mm 0; } .band h2 { margin: 0; font-size: 21pt; font-weight: 900; letter-spacing: -.03em; } .band p { margin: .8mm 0 0; font-size: 9.5pt; color: var(--s); }
.band.b-prac { background: var(--t); color: #fff; } .band.b-prac p { color: #fff; opacity: .85; } .band.b-quick { background: var(--m); } .band.b-quick h2 { color: var(--t); } .band.b-sol { background: var(--k); color: #fff; } .band.b-sol p { color: #fff; opacity: .7; }
.rule { position: absolute; width: 0; border-left: .25mm solid var(--l); }
.head { position: absolute; left: 19mm; right: 19mm; top: 13mm; display: flex; gap: 2.4mm; align-items: center; } .head b { font-size: 11pt; font-weight: 900; } .head span { padding: 1mm 3.6mm; border-radius: 99mm; background: var(--m); color: var(--t); font-size: 8.5pt; font-weight: 800; }
.pn { position: absolute; bottom: 10mm; right: 19mm; font-size: 11pt; font-weight: 900; color: var(--t); } .fn { position: absolute; bottom: 11mm; left: 19mm; font-size: 8pt; color: var(--s); }
.tab { position: absolute; right: 0; width: 7mm; height: 26mm; background: var(--t); border-radius: 3.5mm 0 0 3.5mm; color: #fff; text-align: center; padding-top: 2mm; overflow: hidden; } .tab b { display: block; font-size: 10.5pt; } .tab span { writing-mode: vertical-rl; font-size: 6.5pt; font-weight: 700; margin-top: 1mm; }
.body.l .head { flex-direction: row-reverse; } .body.l .pn { right: auto; left: 19mm; } .body.l .fn { left: auto; right: 19mm; } .body.l .tab { right: auto; left: 0; border-radius: 0 3.5mm 3.5mm 0; }
.contents .pn { left: 20mm; right: auto; }
.quick { position: absolute; } .quick h3 { white-space: nowrap; margin: 8mm 0 2mm; padding-bottom: 2mm; border-bottom: .5mm solid var(--t); font-size: 13pt; font-weight: 900; letter-spacing: -.02em; display: flex; align-items: baseline; gap: 3mm; } .quick h3:first-child { margin-top: 2mm; } .quick h3 i { font-style: normal; font-size: 9pt; font-weight: 600; color: var(--s); }
.qr { display: flex; align-items: baseline; gap: 5mm; min-height: 7.2mm; box-sizing: border-box; padding: .7mm 1mm; border-bottom: .2mm solid var(--l); font-size: 11pt; font-weight: 600; line-height: 1.45; } .qr b { flex: none; width: 9mm; text-align: right; font-weight: 900; color: var(--t); } .qr span { min-width: 0; overflow-wrap: anywhere; } .qr .katex { font-size: 1em; } .qr .m { margin: 0 .8mm; }
.c { font-size: 1.35em; font-weight: 500; line-height: 1; }
.sh { display: flex; align-items: center; gap: 2.4mm; height: 7mm; margin-bottom: 2.4mm; font-size: 7.5pt; color: var(--s); white-space: nowrap; overflow: hidden; } .sh b { flex: none; min-width: 7mm; height: 7mm; padding: 0 1.6mm; border-radius: 2mm; background: var(--t); color: #fff; font-size: 10.5pt; font-weight: 900; display: grid; place-items: center; }
.sh em { margin-left: auto; font-style: normal; padding: .9mm 3.4mm; border-radius: 99mm; background: var(--m); color: var(--t); font-size: 9pt; font-weight: 900; max-width: 58mm; overflow: hidden; text-overflow: ellipsis; } .sh em .katex { font-size: 1em; } .sh em .c { font-size: 1.15em; }
"""


# ───────── 굽기·등록 ─────────
_pw = None; _browser = None
def browser():
    global _pw, _browser
    if _browser is None:
        from playwright.sync_api import sync_playwright
        _pw = sync_playwright().start(); _browser = _pw.chromium.launch()
    return _browser
def reset_browser():
    global _pw, _browser
    try: _browser.close(); _pw.stop()
    except Exception: pass
    _pw = _browser = None


def shrink(pdf, jid=None):
    """PDF 안 캡쳐 그림을 회색 16단계(4비트)로 다시 담는다. 글자 그림이라 보기엔 같고 파일은 40% 로 준다."""
    import fitz, zlib, numpy as np
    d = fitz.open(pdf); seen = set()
    for no, pg in enumerate(d, 1):
        if jid: progress(jid, 'pack', no, len(d))
        for im in pg.get_images(full=True):
            x = im[0]
            if x in seen or im[1]: continue
            seen.add(x); pix = fitz.Pixmap(d, x)
            if pix.n != 1: pix = fitz.Pixmap(fitz.csGRAY, pix)
            a = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, :pix.width]
            q = (a.astype(np.uint16) * 15 + 127) // 255
            if q.shape[1] % 2: q = np.pad(q, ((0, 0), (0, 1)), constant_values=15)
            d.update_stream(x, zlib.compress(((q[:, 0::2] << 4) | q[:, 1::2]).astype(np.uint8).tobytes(), 9), new=False, compress=False)
            for k, v in (('ColorSpace', '/DeviceGray'), ('BitsPerComponent', '4'), ('Filter', '/FlateDecode'), ('DecodeParms', 'null')): d.xref_set_key(x, k, v)
    if jid: progress(jid, 'save')
    tmp = pdf + '.tmp'; d.save(tmp, garbage=4, deflate=True); d.close(); os.replace(tmp, pdf)


def bake(job):
    import fitz
    t0 = time.time(); jid = job['id']; wd = os.path.join(WORK, jid); os.makedirs(os.path.join(wd, 'img'), exist_ok=True)
    sim = job.get('kind') == 'similar'
    if sim: job['_exam'] = exam_label(job)
    progress(jid, 'load')
    book, dropped = (load_similar if sim else load)(job, os.path.join(wd, 'img'))
    if not book: raise RuntimeError('실을 문항이 없음')
    progress(jid, 'layout')
    doc, info = build(job, book, wd)
    hp = os.path.join(wd, 'book.html'); open(hp, 'w', encoding='utf-8').write(doc); pdf = os.path.join(wd, 'book.pdf')
    pg = browser().new_page()
    try:
        pg.goto('file:///' + hp.replace('\\', '/'), wait_until='networkidle', timeout=120000); pg.wait_for_selector('body[data-ok]', timeout=60000)
        pg.evaluate('document.fonts.ready'); pg.wait_for_timeout(1500)
        m_all, m_ok, m_err = pg.locator('.m').count(), pg.locator('.m .katex').count(), pg.locator('.mx').count()
        if m_err: log(f'그리지 못해 「해설 참조」로 바꾼 정답 수식 {m_err}')
        if m_all != m_ok: raise RuntimeError(f'수식 그리기 실패 {m_ok}/{m_all}')
        over = pg.evaluate('[...document.querySelectorAll(".page")].map((p, i) => p.scrollWidth > p.clientWidth + 1 ? i + 1 : 0).filter(Boolean)')
        if over: log(f'쪽 밖으로 넘친 내용 {over}')
        progress(jid, 'pdf')
        pg.pdf(path=pdf, prefer_css_page_size=True, print_background=True)
    finally: pg.close()
    shrink(pdf, jid)
    progress(jid, 'save')
    d = fitz.open(pdf); n_pages = len(d)
    if d[0].get_drawings()[0]['rect'][2] < d[0].rect.width - 3: raise RuntimeError('책이 줄어서 찍힘(쪽 밖으로 넘친 내용)')
    shot = lambda no, dpi: d[no - 1].get_pixmap(dpi=dpi).tobytes('png')
    cover = shot(1, 96); s = info['samples']; sample_pages = list(dict.fromkeys(x for x in ((2, 3, s.get('quick'), s.get('quick', 0) + 1) if info.get('kind') == 'similar' else (3, s.get('type'), s.get('prac'), s.get('quick'))) if x and x <= n_pages))
    sample_png = [shot(no, 80) for no in sample_pages]; d.close()
    info.update(pages=n_pages, dropped=len(dropped), sec=round(time.time() - t0, 1), bytes=os.path.getsize(pdf), katex_err=m_err)
    return pdf, cover, sample_png, info


def register(job, pdf, cover, sample_png, info):
    jid = job['id']; progress(jid, 'upload'); put = lambda bucket, path, data, ct: http('POST', f'/storage/v1/object/{bucket}/{path}', data, {'Content-Type': ct, 'x-upsert': 'true'}, timeout=300)
    pdf_path = f'store/pdf/booklet-{jid.replace("-", "")[:16]}.pdf'; put('exam-materials', pdf_path, open(pdf, 'rb').read(), 'application/pdf')
    cover_path = f'store/covers/booklet-{jid}.png'; put('hwpx', cover_path, cover, 'image/png')
    samples = []
    for i, png in enumerate(sample_png, 1):
        p = f'store/samples/booklet-{jid}-{i}.png'; put('hwpx', p, png, 'image/png'); samples.append(p)
    us = info['units']; ulist = ', '.join(us) if len(us) <= 3 else f'{us[0]} 외 {len(us) - 1}단원'
    n = info['total']
    if info.get('kind') == 'similar':
        name = f'{info["short"]} {info["grade"]} {info["exam"]}'
        row = dict(slug='booklet-' + jid.replace('-', '')[:16], series=SIM_SERIES, title=f'{name} · 비슷한 기출문제', subtitle=f'{name} 시험과 문항마다 가장 비슷한 다른 학교 기출 {n}문항 — 빠른 정답·해설 포함',
                   grade=job.get('grade'), subject=None,
                   description=(f'{info["school"]} {info["grade"]} {info["exam"]} 시험의 문항마다, 다른 학교 기출문제 가운데 가장 비슷한 문제를 한 문제씩 골라 같은 순서로 실었습니다.\n'
                                '번호는 원래 시험의 문항 번호와 같아서, 틀렸던 번호만 골라 다시 풀어 볼 수 있습니다. 빠른 정답과 문제별 해설은 책 맨 뒤에 모았습니다.'),
                   contents={'시험': name, '문항': f'{n}문항', '분량': f'{info["pages"]}쪽 PDF'},
                   contents_description='책 표지 뒤에 문제가 원래 시험과 같은 순서로 나오고, 빠른 정답과 정답과 해설은 책 맨 뒤에 모았습니다. 문제마다 출처(학교·연도·시험·번호)와 난이도가 적혀 있습니다.',
                   usage_notes='원래 시험을 푼 뒤, 같은 번호의 비슷한 문제로 한 번 더 풀어 보세요. 빠른 정답으로 먼저 채점한 뒤 틀린 문제만 해설을 보면 됩니다.',
                   cover_path=cover_path, cover_text_color='#1C2430', sample_paths=samples, price=SIM_PRICE, published=PUBLISH, sort_order=9000, pdf_path=pdf_path)
        got = http('POST', '/rest/v1/store_books?on_conflict=slug', row, {**JSONH, 'Prefer': 'return=representation,resolution=merge-duplicates'})
        return got[0]['id'], row['slug']
    row = dict(slug='booklet-' + jid.replace('-', '')[:16], series=SERIES, title=f'{info["short"]} {info["grade"]} 유형 문제집 · {ulist}',
               subtitle=f'{info["years"]} {info["short"]} 기출 {n}문항을 유형별로 — 빠른 정답·해설 포함', grade=job.get('grade') if re.fullmatch(r'고[1-3]', job.get('grade') or '') else None, subject=None,
               description=(f'{info["school"]} {info["grade"]} 시험에 {info["years"]}년 동안 실제로 나온 문제 {n}문항을 단원별·유형별로 다시 묶은 문제집입니다.\n'
                            f'난이도 5 이하 {info["low"]}문항은 유형 이름을 붙여 「유형 익히기」에, 난이도 6 이상 {info["high"]}문항은 「연습문제」에 실었습니다. '
                            '빠른 정답과 문제별 해설은 책 맨 뒤에 모았습니다.'),
               contents={'단원': ', '.join(us), '문항': f'유형 익히기 {info["low"]} · 연습문제 {info["high"]}', '분량': f'{info["pages"]}쪽 PDF'},
               contents_description='', usage_notes='유형 익히기로 유형을 잡고, 연습문제로 우리 학교가 변별하는 난이도를 확인하세요. 빠른 정답으로 먼저 채점한 뒤 틀린 문제만 해설을 보면 됩니다.',
               cover_path=cover_path, cover_text_color='#1C2430', sample_paths=samples, price=n * PRICE_PER_QUESTION, published=PUBLISH, sort_order=9000, pdf_path=pdf_path)
    got = http('POST', '/rest/v1/store_books?on_conflict=slug', row, {**JSONH, 'Prefer': 'return=representation,resolution=merge-duplicates'})
    return got[0]['id'], row['slug']


def run_job(job, owned=''):
    jid = job['id']
    try:
        try: pdf, cover, samples, info = bake(job)
        except Exception as e:
            if 'Target' not in repr(e) and 'closed' not in repr(e): raise
            reset_browser(); pdf, cover, samples, info = bake(job)          # 크롬이 죽었으면 한 번 다시
        book_id, slug = register(job, pdf, cover, samples, info)
        done = patch(jid, {'status': 'ready', 'done_at': 'now', 'book_id': book_id, 'n_questions': info['total'], 'pages': info['pages'], 'sec': info['sec'], 'error': None}, owned)
        log('완료', jid, slug, info['total'], '문항', info['pages'], '쪽', info['sec'], '초', round(info['bytes'] / 1e6, 1), 'MB', '뺀 문항', info['dropped'], '수식 오류', info['katex_err'])
        return bool(done), info, slug
    except Exception as e:
        log('실패', jid, repr(e)[:300]); log(traceback.format_exc()[-1200:])
        try: patch(jid, {'status': 'error', 'done_at': 'now', 'error': repr(e)[:300]}, owned)
        except Exception: pass
        reset_browser(); return False, None, None
    finally:
        import shutil; shutil.rmtree(os.path.join(WORK, jid), ignore_errors=True)


def one():
    got = http('GET', '/rest/v1/booklet_jobs?select=id&status=eq.pending&order=created_at&limit=1')
    if not got: return False
    jid = got[0]['id']
    mine = patch(jid, {'status': 'working', 'started_at': 'now', 'worker': NAME}, '&status=eq.pending')   # 먼저 잡은 쪽만
    if not mine: return True
    run_job(mine[0], '&status=eq.working&worker=eq.' + urllib.parse.quote(NAME, safe=''))
    return True


def main():
    if '--job' in sys.argv:
        jid = sys.argv[sys.argv.index('--job') + 1]
        job = http('GET', f'/rest/v1/booklet_jobs?select=*&id=eq.{jid}')[0]
        patch(jid, {'status': 'working', 'started_at': 'now', 'worker': NAME})
        ok, info, slug = run_job(job); print('결과', ok, slug, json.dumps(info, ensure_ascii=False) if info else ''); reset_browser(); return
    log('시작', NAME)
    while True:
        try: busy = one()
        except Exception as e:
            log('오류', repr(e)[:300]); busy = False; time.sleep(8)
        if not busy: time.sleep(2)


if __name__ == '__main__':
    main()
