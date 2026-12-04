import type { IconName } from '@/components/Icon';
import { JOB_APPS } from './apps';
import { EXAMPLES } from './examples';

// The tools the app has, in the live sidebar order; uploaded samples override these fallback posters.
// `features` are the job features whose Runs the "most used" sort counts for a tool (the Library makes none).
// Explore shows them as its tool cards, and the changelog borrows their pictures for an entry about the tool.
export const FEATURES: { href: string; sample: string; title: string; icon: IconName; poster: string; features: string[] }[] = [
  { href: '/try-on', sample: 'feature-try-on', title: 'Thử đồ', icon: 'tryon', poster: EXAMPLES[2]!.poster, features: ['try_on'] },
  { href: '/image-generation', sample: 'feature-image-generation', title: 'Tạo ảnh', icon: 'image', poster: EXAMPLES[3]!.poster, features: ['image'] },
  { href: '/create', sample: 'feature-create-videos', title: 'Tạo video', icon: 'create', poster: EXAMPLES[0]!.poster, features: ['video'] },
  { href: '/marketing-studio', sample: 'feature-marketing-studio', title: 'Marketing Studio', icon: 'megaphone', poster: EXAMPLES[1]!.poster, features: ['marketing'] },
  { href: '/apps', sample: 'feature-apps', title: 'Ứng dụng', icon: 'apps', poster: '/artwork/explore-apps.svg', features: JOB_APPS.map((a) => a.feature) },
  { href: '/library', sample: 'feature-library', title: 'Thư viện', icon: 'library', poster: '/artwork/explore-library.svg', features: [] },
];
