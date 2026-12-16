/* Consistent iconography: one Lucide set, one stroke weight, keyed for data-driven use. */
import {
  Moon, Footprints, BookOpen, Mic, ShieldCheck, Dumbbell, Compass, BedDouble, Heart, Droplet, Brain, PenLine, Activity, Music, Leaf, Code, Star, CircleCheck,
  Utensils, ShoppingBasket, Fuel, Car, ShoppingBag, GraduationCap, Film, Repeat, Receipt, Plane, Ellipsis, Book, Coffee, Sunrise, Lightbulb, Feather, Telescope, Globe, Briefcase, Smile,
  Sparkles, Flame, Crown, Scroll, Trophy, NotebookPen, Timer, Wallet,
  type LucideIcon, type LucideProps,
} from 'lucide-react';

export const ICONS: Record<string, LucideIcon> = {
  moon: Moon,
  walk: Footprints,
  book: BookOpen,
  mic: Mic,
  shield: ShieldCheck,
  dumbbell: Dumbbell,
  compass: Compass,
  bed: BedDouble,
  heart: Heart,
  water: Droplet,
  brain: Brain,
  pen: PenLine,
  run: Activity,
  music: Music,
  leaf: Leaf,
  code: Code,
  star: Star,
  check: CircleCheck,
  coffee: Coffee,
  sunrise: Sunrise,
  idea: Lightbulb,
  feather: Feather,
  telescope: Telescope,
  globe: Globe,
  briefcase: Briefcase,
  smile: Smile,
  // expense categories
  utensils: Utensils,
  basket: ShoppingBasket,
  fuel: Fuel,
  car: Car,
  bag: ShoppingBag,
  grad: GraduationCap,
  film: Film,
  repeat: Repeat,
  receipt: Receipt,
  plane: Plane,
  dots: Ellipsis,
  books: Book,
  sparkles: Sparkles,
  flame: Flame,
  crown: Crown,
  scroll: Scroll,
  trophy: Trophy,
  droplet: Droplet,
  notebook: NotebookPen,
  timer: Timer,
  wallet: Wallet,
};

export const ACTIVITY_ICON_KEYS = ['moon', 'walk', 'book', 'mic', 'shield', 'dumbbell', 'compass', 'bed', 'heart', 'water', 'brain', 'pen', 'run', 'music', 'leaf', 'code', 'star', 'coffee', 'sunrise', 'idea', 'feather', 'telescope', 'globe', 'briefcase', 'smile'];
export const CATEGORY_ICON_KEYS = ['utensils', 'basket', 'fuel', 'car', 'bag', 'dumbbell', 'grad', 'books', 'film', 'repeat', 'receipt', 'heart', 'plane', 'dots', 'coffee', 'music', 'globe', 'briefcase'];

export function Icon({ name, ...p }: { name: string } & LucideProps) {
  const C = ICONS[name] ?? CircleCheck;
  return <C strokeWidth={2} {...p} />;
}
