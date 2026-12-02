/** A document link is stored as one ordinary Obsidian wikilink. Its preview is derived on read. */
export type AxisPageChoice = {
  target: string;
  title: string;
  excerpt?: string;
};

export type AxisPageLinks = {
  choose(): Promise<AxisPageChoice | null>;
  resolve(target: string): Promise<AxisPageChoice | null>;
  open(target: string): Promise<void>;
};
