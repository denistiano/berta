export type Lang = "bg" | "en";
export type L10n = { bg: string; en: string };

export interface SizeDef { id: string; price: number; label: L10n; aliases?: string[] }
export interface VariantDef { id: string; bg: string; en: string; aliases: { bg: string[]; en: string[] } }
export interface ExtraDef { id: string; price: number }
export interface MenuItem {
  id: string; cat: string; bg: string; en: string; gender: "m" | "f" | "n" | "pl";
  forms?: { pl?: string; def?: string };
  aliases: { bg: string[]; en: string[] };
  price: number;
  sizes?: SizeDef[]; defaultSize?: string;
  variants?: VariantDef[]; requiresVariant?: boolean; defaultVariant?: string;
  components: string[]; extras: ExtraDef[];
  subs?: { from: string[]; to: string[] };
  tags: string[];
}
export interface Ingredient { name: L10n; aliases: { bg: string[]; en: string[] }; allergen?: string }
export interface NoteDef { id: string; scope: "order" | "item"; bg: string; en: string; allergen?: string; aliases: { bg: string[]; en: string[] } }
export interface Menu {
  restaurant: { name: string; nameEn: string; currency: string };
  categories: { id: string; bg: string; en: string; icon: string }[];
  sizes: Record<string, { bg: string; en: string; aliases: { bg: string[]; en: string[] } }>;
  ingredients: Record<string, Ingredient>;
  notes: NoteDef[];
  items: MenuItem[];
}

export type Intent = "add" | "remove" | "replace" | "repeat" | "modify" | "question" | "note" | "confirm" | "cancel" | "greeting" | "filler";
export const INTENTS: Intent[] = ["add", "remove", "replace", "repeat", "modify", "question", "note", "confirm", "cancel", "greeting", "filler"];
export type SlotTag = "ITEM" | "QTY" | "ING" | "SIZE" | "NOTE";
export const SLOT_TAGS: SlotTag[] = ["ITEM", "QTY", "ING", "SIZE", "NOTE"];
export const BIO_LABELS: string[] = ["O", ...SLOT_TAGS.flatMap((t) => ["B-" + t, "I-" + t])];

export interface Extra { id: string; qty: number }
export interface Subst { from: string; to: string }
/** One order line. Notes are note ids (from the catalog) or free text prefixed with "text:". */
export interface Line {
  uid: string;
  itemId: string;
  qty: number;
  size?: string;
  variant?: string;
  removals: string[];
  extras: Extra[];
  subs: Subst[];
  notes: string[];
  approx?: boolean;
  needsVariant?: boolean;
}
export interface Unknown { uid: string; text: string; qty: number; suggestions: string[] }
export interface Order {
  lines: Line[];
  notes: string[];
  unknown: Unknown[];
  status: "open" | "confirmed" | "cancelled";
}
