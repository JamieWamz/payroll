import { createContext } from 'react';

/**
 * Where a screen's one primary action goes: the shell's page header, beside
 * the page title. Screens render <PageActions> and the shell provides the
 * element. Null outside the shell (tests, the import wizard on its own).
 */
export const PageActionSlot = createContext<HTMLElement | null>(null);
