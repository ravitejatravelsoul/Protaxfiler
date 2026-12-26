import { useSyncExternalStore } from "react";

const never = () => () => undefined;

/** False in server HTML and until React has attached its handlers; controls wait for it. */
export const useHydrated = () => useSyncExternalStore(never, () => true, () => false);
