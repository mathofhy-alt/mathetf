// register.py 가 만든 파일 — 손으로 고치지 않는다. 경로를 글자 그대로 적어야 배포 묶음에 양식 파일이 들어간다.
import path from 'path';

export function templateFilePath(id: string): string | null {
    switch (id) {
        case 'whimoon': return path.join(process.cwd(), '휘문형양식.hml');
        case 'gaepo': return path.join(process.cwd(), 'exam-templates', 'gaepo.hml');
        case 'kyunggi': return path.join(process.cwd(), 'exam-templates', 'kyunggi.hml');
        case 'kyunggi-girls': return path.join(process.cwd(), 'exam-templates', 'kyunggi-girls.hml');
        case 'dankook-sw': return path.join(process.cwd(), 'exam-templates', 'dankook-sw.hml');
        case 'dankook': return path.join(process.cwd(), 'exam-templates', 'dankook.hml');
        case 'sejong': return path.join(process.cwd(), 'exam-templates', 'sejong.hml');
        case 'sookmyung': return path.join(process.cwd(), 'exam-templates', 'sookmyung.hml');
        case 'apgujeong': return path.join(process.cwd(), 'exam-templates', 'apgujeong.hml');
        case 'youngdong': return path.join(process.cwd(), 'exam-templates', 'youngdong.hml');
        case 'eunkwang': return path.join(process.cwd(), 'exam-templates', 'eunkwang.hml');
        case 'joongdong': return path.join(process.cwd(), 'exam-templates', 'joongdong.hml');
        case 'joongsan': return path.join(process.cwd(), 'exam-templates', 'joongsan.hml');
        case 'cau': return path.join(process.cwd(), 'exam-templates', 'cau.hml');
        case 'jinseon': return path.join(process.cwd(), 'exam-templates', 'jinseon.hml');
        case 'poongmoon': return path.join(process.cwd(), 'exam-templates', 'poongmoon.hml');
        case 'hyundai': return path.join(process.cwd(), 'exam-templates', 'hyundai.hml');
        default: return null;
    }
}
