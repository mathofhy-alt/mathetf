import { useCallback, useRef } from 'react';

// [12/22] 렌더마다 새로 만들어지는 핸들러를 「주소가 변하지 않는 함수」로 감싼다.
//   React.memo 카드에 넘겨도 카드가 다시 그려지지 않고, 누르는 순간에는 항상 가장 최근 렌더의 함수(최신 상태)를 부른다.
//   로직은 감싼 함수 그대로라 동작은 바뀌지 않는다.
export function useStableHandler<A extends any[], R>(fn: (...args: A) => R): (...args: A) => R {
    const ref = useRef(fn);
    ref.current = fn;
    return useCallback((...args: A) => ref.current(...args), []);
}
