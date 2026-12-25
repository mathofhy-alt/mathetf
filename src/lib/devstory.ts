// [12/25 대표] Dev Story — 개발 내용과 사용법을 적는 게시판.
// 공지(notices) 테이블을 그대로 쓴다. 본문 맨 앞의 머리말(<!--devstory … -->)로 공지와 구분하고,
// 분류·주제·한 줄 요약·바로 가기·초안 여부를 그 안에 적는다(테이블 구조는 건드리지 않는다).
export const DS_MARK = '<!--devstory';
export const DS_CATEGORIES = ['새 기능', '더 좋아졌어요', '사용법'] as const;
export type DsCategory = (typeof DS_CATEGORIES)[number];
export type DsMeta = { category: DsCategory; topic: string; summary: string; linkUrl: string; linkLabel: string; draft: boolean };
export type DsPost = DsMeta & { id: string; title: string; created_at: string; body: string; image: string | null; minutes: number };

const IMG = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/\S+\.(png|jpg|jpeg|webp)$/;
export const isDsImage = (line: string) => IMG.test(line.trim());

export function parseDs(content: string): { meta: DsMeta; body: string } | null {
    if (!content.startsWith(DS_MARK)) return null;
    const end = content.indexOf('-->');
    if (end < 0) return null;
    const meta: DsMeta = { category: '새 기능', topic: '', summary: '', linkUrl: '', linkLabel: '', draft: false };
    for (const line of content.slice(DS_MARK.length, end).split('\n')) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
        if (k === 'category' && (DS_CATEGORIES as readonly string[]).includes(v)) meta.category = v as DsCategory;
        else if (k === 'topic') meta.topic = v;
        else if (k === 'summary') meta.summary = v;
        else if (k === 'link') meta.linkUrl = v;
        else if (k === 'linkLabel') meta.linkLabel = v;
        else if (k === 'draft') meta.draft = v === 'true';
    }
    return { meta, body: content.slice(end + 3).replace(/^\n+/, '') };
}

// 머리말 값은 한 줄이어야 하고 주석을 닫는 글자가 들어가면 안 된다
//   DB 읽기 규칙은 머리말 안의 「draft: true」 글자로 초안을 가린다 — 요약 같은 칸에 그 글자가 들어가면 공개 글이 회원에게 안 보이므로 쌍점을 뺀다
const one = (s: string) => s.replace(/\s*\n\s*/g, ' ').replace(/-->/g, '→').replace(/draft:(\s*true)/gi, 'draft$1').trim();
export function buildDs(meta: DsMeta, body: string): string {
    return [DS_MARK, `category: ${meta.category}`, `topic: ${one(meta.topic)}`, `summary: ${one(meta.summary)}`,
        `link: ${one(meta.linkUrl)}`, `linkLabel: ${one(meta.linkLabel)}`, `draft: ${meta.draft ? 'true' : 'false'}`, '-->', body.trim()].join('\n');
}

export function toDsPost(row: { id: string; title: string; content: string; created_at: string }): DsPost | null {
    const p = parseDs(row.content || '');
    if (!p) return null;
    const lines = p.body.split('\n');
    const image = lines.find(isDsImage)?.trim() || null;
    const letters = lines.filter(l => !isDsImage(l)).join('').length + p.meta.summary.length;
    return { id: row.id, title: row.title, created_at: row.created_at, ...p.meta, body: p.body, image, minutes: Math.max(1, Math.round(letters / 500)) };
}

export type DsBlock = { t: 'h'; text: string } | { t: 'p'; text: string } | { t: 'steps'; start: number; items: string[] } | { t: 'img'; src: string };
// 본문 약속: 「## 」소제목 · 「1. 」로 시작하는 줄이 이어지면 번호 단계 · 그림 주소만 있는 줄은 그림 · 빈 줄로 문단 나눔
export function dsBlocks(body: string): DsBlock[] {
    const out: DsBlock[] = [];
    let para: string[] = [];
    const flush = () => { if (para.length) { out.push({ t: 'p', text: para.join('\n') }); para = []; } };
    for (const raw of body.split('\n')) {
        const line = raw.trim();
        // 번호는 두 자리까지. 「2026. 12. 20.」「12. 25. 공개」 같은 날짜 줄은 단계가 아니다(「2. 1.5배로 확대」는 단계다 — 날짜는 「숫자.」 뒤가 빈칸이거나 줄 끝)
        const isDate = /^\d{1,4}\.\s*\d{1,2}\.(\s*\d{1,2}\.?)?(\s|$)/.test(line);
        const step = isDate ? null : /^(\d{1,2})[.)]\s+(.*)$/.exec(line);
        if (!line) flush();
        else if (line.startsWith('## ')) { flush(); out.push({ t: 'h', text: line.slice(3).trim() }); }
        else if (isDsImage(line)) { flush(); out.push({ t: 'img', src: line }); }
        else if (step) {
            flush();
            // 적은 번호를 그대로 쓴다 — 단계 사이에 그림·문단이 끼어도 번호가 1 로 돌아가지 않는다
            const n = Number(step[1]), last = out[out.length - 1];
            if (last && last.t === 'steps' && last.start + last.items.length === n) last.items.push(step[2]); else out.push({ t: 'steps', start: n, items: [step[2]] });
        } else para.push(line);
    }
    flush();
    return out;
}

export const dsDate = (value: string) => new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'Asia/Seoul' }).format(new Date(value));
export const DS_ADMIN = 'mathofhy@naver.com';
