import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { examEditorials } from '@/lib/exam-editorials';
import LongEditorialArticle, { type LongEditorial } from '@/components/LongEditorial';
import SimilarExams from '@/components/SimilarExams';
import ExamEditorialArticle from '@/components/ExamEditorial';
import Header from '@/components/Header';
import ExamPreview from '@/components/exam/ExamPreview';
import ExamGet from '@/components/exam/ExamGet';
import ExamOpinionFold from '@/components/exam/ExamOpinionFold';
import { ExamOpinion } from '@/components/ExamOpinions';
import FreeProblemCTA from '@/components/FreeProblemCTA';
import PaidMaterialChoice from '@/components/PaidMaterialChoice';
import BookletCard from '@/components/BookletCard';
import SimilarCard from '@/components/SimilarCard';
import { schoolDestination } from '@/lib/discovery';
import { getSchoolAddress } from '@/lib/school-address';
import ReportSchoolButton from '@/components/ReportSchoolButton';

type Props = {
  row: any;
  previews: string[];
  questionCount: number | null;
  sourceKey: string | null;
  hasDb: boolean;
  hasSolutionMaterial: boolean;
  canStartWithQuestions: boolean;
  createHref: string;
  otherYears: { id: string; exam_year: number }[];
  paidPdfId: string | null;
  paidMaterials: { id: string; type: 'PDF' | 'HWP'; price: number }[];
  opinionExamId: string | null;
  opinions: ExamOpinion[];
  narrative: string[];
  concepts: string[];
  composition: { total: number; byUnit: { unit: string; count: number }[]; easy: number; mid: number; hard: number } | null;
  relatedExams: { id: string; school: string; exam_year: number; grade: number; semester: number; exam_type: string; subject: string | null }[];
  nearbyExams?: { id: string; school: string; district: string | null; exam_year: number }[];
  relatedReport: { slug: string; title: string } | null;
  longEditorial?: LongEditorial | null;
};

// 단원 막대 위 큰 제목 — 숫자로 확인되는 사실만 말한다(동률이면 '가장 많고'라고 하지 않는다)
function unitHeadline(units: { unit: string; count: number }[]) {
  if (units.length === 0) return null;
  if (units.length === 1) return <>모든 문항이 {units[0].unit}<br />단원에서 나왔습니다</>;
  const top = units.filter(u => u.count === units[0].count);
  if (top.length > 1) return <>{top.slice(0, 3).map(u => u.unit).join(', ')}<br />단원이 가장 많이 나왔습니다</>;
  const next = units.slice(1, 3).map(u => u.unit).join(', ');
  return <>{units[0].unit} 단원이 가장 많고,<br />{next} 순입니다</>;
}

export default function ExamDetailV2({ row, previews, questionCount, sourceKey, hasDb, hasSolutionMaterial, canStartWithQuestions, createHref, otherYears, paidMaterials, opinionExamId, opinions, narrative, concepts, composition, relatedExams, nearbyExams = [], relatedReport, longEditorial = null }: Props) {
  const solUrl = previews.find(u => /_s1\.webp/.test(u || ''));
  const hasSolPreview = !!solUrl;
  const shownPreviews = hasSolPreview ? [previews[0], solUrl as string] : previews.slice(0, 1);

  const editorial = examEditorials[row.id];
  const isMock = row.exam_type === '모의고사' || row.exam_type === '수능';
  const period = isMock ? `${row.semester}월` : `${row.semester}학기`;
  const title = `${row.school} ${row.exam_year}년 ${row.grade ? `${row.grade}학년 ` : ''}${period} ${row.exam_type || ''}`.replace(/\s+/g, ' ').trim();
  const titleRest = title.slice(String(row.school).length).trim();
  const subject = row.subject || '수학';
  const previewLabel = `${title} ${subject}`;
  const schoolAddress = isMock ? null : getSchoolAddress(row.school, row.region, row.district);
  const units = composition ? [...composition.byUnit].sort((a, b) => b.count - a.count) : [];
  const bookletExamUnits = units.map(u => u.unit);
  const maxUnit = Math.max(1, ...units.map(u => u.count));
  const hasMore = otherYears.length > 0 || relatedExams.length > 0;
  const examName = `${row.grade ? `${row.grade}학년 ` : ''}${period} ${row.exam_type || ''}`.trim();
  const nearArea = nearbyExams.some(e => e.district && e.district === row.district) ? row.district : row.region;

  const similarSets = longEditorial?.similar_exams;
  const similarCount = (similarSets?.hard_similar?.length || 0) + (similarSets?.method_similar?.length || 0);
  const isHigh = /고등학교$/.test(row.school);
  // 손으로 쓴 분석글(110장)은 길어서 오른쪽 단에 두면 미리보기 아래가 1,400px 빈다 → 그때는 한 단으로 내려 쌓는다
  const hasRight = !editorial && (!!composition || !!(opinionExamId && questionCount));
  const moreTitle = hasMore ? `${row.school}의 다른 시험지` : nearbyExams.length > 0 ? `${nearArea} 다른 학교의 ${examName}` : '다른 기출 둘러보기';
  const moreSub = hasMore ? `${relatedExams.length + otherYears.length}개` : nearbyExams.length > 0 ? `같은 시기에 치른 이웃 학교 시험지 ${nearbyExams.length}개` : '학교별 기출과 출제 동향';

  // [12/26 대표] 화면 개편 — 「이것저것 너무 많이 들어가 뭐가 뭔지 모르겠다」. 시안 「다. 누구세요 스위치」.
  //   제목 → 스위치 + 받기 카드 한 줄 → 미리보기(왼쪽)·시험 분석과 의견(오른쪽) → 더 보기 접기 3개(다른 시험지·비슷한 시험지·분석글).
  //   없앤 내용은 없다. 접힌 것도 HTML 에는 그대로 있다.
  return (
    <div className="rd rd-x rd-xo">
      <Header />
      <div>
        <section className="rd-wrap rd-x-top">
          <Link href={schoolDestination(row.school)} className="rd-x-back"><ChevronLeft size={18} aria-hidden="true" />{row.school} 시험지 목록</Link>
          <h1 className="rd-x-h1">{row.school}{' '}<span>{titleRest}</span></h1>
          <div className="rd-x-meta">
            <span className="rd-pill is-accent">{subject}</span>
            {questionCount ? <span className="rd-pill">{questionCount}문항</span> : null}
            {schoolAddress && <span className="rd-x-addr">{schoolAddress}</span>}
          </div>
        </section>

        <ExamGet
          free={row.free_pdf_url ? <FreeProblemCTA compact examId={row.id} filename={`${row.school}_${row.exam_year}_${row.grade}_${row.semester}_${row.exam_type}_문제.pdf`} sourceKey={sourceKey} school={row.school} createHref={createHref} hasSolutionMaterial={hasSolutionMaterial && paidMaterials.length > 0} /> : null}
          paid={hasSolutionMaterial ? <PaidMaterialChoice examId={row.id} title={previewLabel} materials={paidMaterials} /> : null}
          similar={hasDb && isHigh ? <SimilarCard skeleton examId={row.id} school={row.school} /> : null}
          booklet={hasDb && isHigh ? <BookletCard compact unitsSlot="rd-xg-units" examId={row.id} school={row.school} grade={row.grade} examUnits={bookletExamUnits} /> : null}
          make={hasDb ? { href: createHref, title: canStartWithQuestions ? `${questionCount}문항으로 시험지 만들기` : '문항 출제 자료 확인하기', count: canStartWithQuestions ? questionCount : null } : null}
          empty={!row.free_pdf_url && !hasSolutionMaterial && !hasDb}
        />

        <section className="rd-wrap">
          <div className={`rd-xm${hasRight ? '' : ' is-solo'}`}>
            <section id="exam-preview" className="rd-x-prev" aria-labelledby="exam-preview-title">
              <div className="rd-x-prev-head">
                <h2 id="exam-preview-title">시험지 미리보기</h2>
                {/* [11/15 대표] 미리보기는 문제 첫 쪽 + 해설 첫 쪽 두 장만, 비회원 포함 모두에게. 옛 미리보기(문제 여러 쪽)는 1쪽만 */}
                <p>{hasSolPreview ? '문제 첫 쪽과 해설 첫 쪽을 누구나 볼 수 있어요.' : '문제 첫 쪽을 누구나 볼 수 있어요.'}</p>
              </div>
              {previews.length > 0 ? <ExamPreview images={shownPreviews} captions={hasSolPreview ? ['문제 1쪽', '해설 1쪽'] : ['문제 1쪽']} label={previewLabel} /> : <p className="rd-x-empty">미리보기를 준비 중입니다.</p>}
            </section>

            {hasRight && <div className="rd-xm-right">

              {!editorial && composition && <section className="rd-x-analysis" aria-labelledby="exam-analysis-title">
                <p className="rd-kicker">시험 분석</p>
                <h2 id="exam-analysis-title" className="rd-x-h2">{unitHeadline(units)}</h2>
                <div className="rd-x-bars">
                  {units.slice(0, 8).map(u => <div key={u.unit} className="rd-x-bar">
                    <span title={u.unit}>{u.unit}</span>
                    <div className="rd-x-track"><span style={{ width: `${Math.round(u.count / maxUnit * 100)}%` }} /></div>
                    <span>{u.count}문항</span>
                  </div>)}
                </div>

                <h3 className="rd-x-sub">문항 난이도 분포</h3>
                <div className="rd-x-bars is-tight">
                  {[{ label: '쉬움', count: composition.easy }, { label: '보통', count: composition.mid }, { label: '어려움', count: composition.hard }].map(item => <div key={item.label} className="rd-x-bar">
                    <span>{item.label}</span>
                    <div className="rd-x-track"><span style={{ width: `${Math.round(item.count / Math.max(1, composition.total) * 100)}%` }} /></div>
                    <span>{item.count}문항</span>
                  </div>)}
                </div>
                <p className="rd-x-note">연결된 {composition.total}개 문항의 분류 결과이며, 학생 평균 점수나 정답률이 아닙니다.</p>

                {concepts.length > 0 && <>
                  <h3 className="rd-x-sub">대표 개념과 유형</h3>
                  <div className="rd-x-concepts">{concepts.slice(0, 12).map(concept => <span key={concept}>{concept.replace(/[:_]/g, ' ')}</span>)}</div>
                </>}

                {narrative.length > 0 && <details className="rd-xf">
                  <summary className="rd-xf-head"><span>분류 결과 설명</span><ChevronDown size={20} aria-hidden="true" /></summary>
                  <div className="rd-xf-body rd-xf-text">{narrative.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
                </details>}
              </section>}

              {opinionExamId && questionCount ? <ExamOpinionFold examId={opinionExamId} questionCount={questionCount} initialOpinions={opinions} /> : null}
            </div>}
          </div>
          {editorial && <div className="rd-xm-below">
            <ExamEditorialArticle editorial={editorial} />
            {opinionExamId && questionCount ? <ExamOpinionFold examId={opinionExamId} questionCount={questionCount} initialOpinions={opinions} /> : null}
          </div>}
        </section>

        <section className="rd-x-more rd-xa-zone" aria-labelledby="exam-more-title">
          <div className="rd-wrap">
            <h2 id="exam-more-title" className="rd-xa-h">더 보기</h2>

            <details className="rd-xa" open>
              <summary><span><b>{moreTitle}</b><small>{moreSub}</small></span><ChevronDown size={22} aria-hidden="true" /></summary>
              <div className="rd-xa-in">
                {hasMore ? <div className="rd-x-rows">
                  {relatedExams.map(item => <Link key={item.id} href={`/exam/${item.id}`} className="rd-x-row">
                    <span><b>{item.exam_year}년 {item.grade}학년 {item.semester}학기 {item.exam_type}</b><small>{item.subject || '수학'}</small></span>
                    <ChevronRight size={22} aria-hidden="true" />
                  </Link>)}
                  {otherYears.map(year => <Link key={year.id} href={`/exam/${year.id}`} className="rd-x-row">
                    <span><b>{year.exam_year}년 {examName}</b><small>같은 시험, 다른 연도</small></span>
                    <ChevronRight size={22} aria-hidden="true" />
                  </Link>)}
                </div> : nearbyExams.length > 0 ? <>
                  {/* 학교에 이 시험지 하나뿐일 때: 같은 지역 다른 학교의 같은 시험 */}
                  <p className="rd-xa-lead">같은 시기에 치른 이웃 학교 시험지예요. 출제 범위와 난이도를 견주어 보세요.</p>
                  <div className="rd-x-rows">
                    {nearbyExams.map(item => <Link key={item.id} href={`/exam/${item.id}`} className="rd-x-row">
                      <span><b>{item.school}</b><small>{item.exam_year}년 {examName}{item.district && item.district !== row.district ? `, ${item.district}` : ''}</small></span>
                      <ChevronRight size={22} aria-hidden="true" />
                    </Link>)}
                  </div>
                </> : null}

                {!hasMore && !isMock && <div className="rd-x-report">
                  <div>
                    <h3>{row.school}의 다른 시험지를 갖고 계신가요?</h3>
                    <p>시험지 사진을 보내 주시면 수식·그림까지 한글 파일로 만들어 드리고, 이 학교 페이지에도 올려 드려요.</p>
                  </div>
                  <ReportSchoolButton label="무료 타이핑 신청" className="rd-btn rd-btn-primary" />
                </div>}

                <div className="rd-x-links">
                  <Link href={schoolDestination(row.school)} className="rd-link">{row.school} 시험지 전체 보기</Link>
                  {relatedReport && <Link href={`/insights/${relatedReport.slug}`} className="rd-link">{relatedReport.title} 출제 동향</Link>}
                  <Link href="/schools" className="rd-link">전국 학교별 기출 보기</Link>
                </div>
              </div>
            </details>

            {similarSets && similarCount > 0 && <details className="rd-xa">
              <summary><span><b>비슷한 문제가 나온 다른 학교 시험지</b><small>시험지 {similarCount}개 · 고난도 문항이 닮았거나 같은 풀이법이 통하는 시험지</small></span><ChevronDown size={22} aria-hidden="true" /></summary>
              <div className="rd-xa-in"><SimilarExams sets={similarSets} bare /></div>
            </details>}

            {longEditorial && <details className="rd-xa">
              <summary><span><b>시험 분석글</b><small>{longEditorial.title}</small></span><ChevronDown size={22} aria-hidden="true" /></summary>
              <div className="rd-xa-in"><LongEditorialArticle editorial={longEditorial} bare /></div>
            </details>}
          </div>
        </section>
      </div>
    </div>
  );
}
