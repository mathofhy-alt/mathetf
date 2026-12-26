/** Exact paper identity; subject and exam type remain part of the match. */
export function samePaper(a:any,b:any):boolean {
 return ['school','grade','semester','exam_type','subject'].every(k=>String(a[k]??'')===String(b[k]??''))
  && String(a.exam_year??a.year??'')===String(b.exam_year??b.year??'')
  && (!a.region||!b.region||a.region===b.region) && (!a.district||!b.district||a.district===b.district);
}
// [12/26 대표] 체험 5문항(?demo=1)은 없앴다 — 예시가 내신 문항이라 이용권 전용 규칙과 맞지 않는다. 옛 주소로 들어오면 그냥 출제 화면이 열린다.
export const ENTRY_KEYS=['blueprint','material','mock','round','school','subject','region','district','semester','exam'] as const;
export function hasEntryContext(params:URLSearchParams):boolean{return ENTRY_KEYS.some(k=>params.has(k));}
export function entryFilters(subject?:string|null){return {units:[],concepts:[],difficulty:[],subjects:subject?[subject]:[],keywords:[],includeOffCurriculum:false,curriculum:['수학(상)','수학(하)','수학I','수학II','미적분'].includes(subject||'')?'2015':'2022'};}
