// What the panel's pages need from the island page (main.ts), which fills these in once at start-up.
// Kept to three questions and a notice, so the pages don't reach into the 3D scene or the live state.
export const host = {
  /** The being's name, or 'it' before it has one. */
  beingName: (): string => 'it',
  /** Hang these artworks (SVG URLs, or null for an empty frame) on the gallery wall. */
  setExhibits: (_slots: Array<string | null>): void => {},
  /** The panel tab that is open: 'feed', 'journal', 'studio', ... */
  activeTab: (): string => 'feed',
  /** Sound was just turned on, so the page can update its sound button. */
  soundChanged: (): void => {},
};
