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
        case 'garak': return path.join(process.cwd(), 'exam-templates', 'garak.hml');
        case 'deoksu': return path.join(process.cwd(), 'exam-templates', 'deoksu.hml');
        case 'munjeong': return path.join(process.cwd(), 'exam-templates', 'munjeong.hml');
        case 'munhyeon': return path.join(process.cwd(), 'exam-templates', 'munhyeon.hml');
        case 'bangsan': return path.join(process.cwd(), 'exam-templates', 'bangsan.hml');
        case 'baemyung': return path.join(process.cwd(), 'exam-templates', 'baemyung.hml');
        case 'boseong': return path.join(process.cwd(), 'exam-templates', 'boseong.hml');
        case 'boin': return path.join(process.cwd(), 'exam-templates', 'boin.hml');
        case 'youngdongil': return path.join(process.cwd(), 'exam-templates', 'youngdongil.hml');
        case 'youngpa-girls': return path.join(process.cwd(), 'exam-templates', 'youngpa-girls.hml');
        case 'ogeum': return path.join(process.cwd(), 'exam-templates', 'ogeum.hml');
        case 'jamsin': return path.join(process.cwd(), 'exam-templates', 'jamsin.hml');
        case 'jamsil': return path.join(process.cwd(), 'exam-templates', 'jamsil.hml');
        case 'jamsil-girls': return path.join(process.cwd(), 'exam-templates', 'jamsil-girls.hml');
        case 'jamil': return path.join(process.cwd(), 'exam-templates', 'jamil.hml');
        case 'jeongsin-girls': return path.join(process.cwd(), 'exam-templates', 'jeongsin-girls.hml');
        case 'changdeok-girls': return path.join(process.cwd(), 'exam-templates', 'changdeok-girls.hml');
        case 'dongduk-girls': return path.join(process.cwd(), 'exam-templates', 'dongduk-girls.hml');
        case 'banpo': return path.join(process.cwd(), 'exam-templates', 'banpo.hml');
        case 'sangmun': return path.join(process.cwd(), 'exam-templates', 'sangmun.hml');
        case 'seomun-girls': return path.join(process.cwd(), 'exam-templates', 'seomun-girls.hml');
        case 'seoul': return path.join(process.cwd(), 'exam-templates', 'seoul.hml');
        case 'seocho': return path.join(process.cwd(), 'exam-templates', 'seocho.hml');
        case 'sehwa': return path.join(process.cwd(), 'exam-templates', 'sehwa.hml');
        case 'sehwa-girls': return path.join(process.cwd(), 'exam-templates', 'sehwa-girls.hml');
        case 'yangjae': return path.join(process.cwd(), 'exam-templates', 'yangjae.hml');
        case 'eonnam': return path.join(process.cwd(), 'exam-templates', 'eonnam.hml');
        case 'cheongdam': return path.join(process.cwd(), 'exam-templates', 'cheongdam.hml');
        default: return null;
    }
}
