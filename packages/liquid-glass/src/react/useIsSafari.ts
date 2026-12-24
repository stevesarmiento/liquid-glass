import { useMemo } from "react";

import { isSafari } from "../scene/is-safari";

export function useIsSafari(): boolean {
  return useMemo(() => isSafari(), []);
}
