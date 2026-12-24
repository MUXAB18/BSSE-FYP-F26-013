import { Briefcase, Factory, PackageCheck, type LucideIcon } from 'lucide-react-native';

import type { StringKey } from '@/i18n';
import type { Portal } from '@/lib/roles';

export const PORTAL_META: Record<Portal, { icon: LucideIcon; label: StringKey; blurb: StringKey; tint: 'peach' | 'sky' | 'lime' }> = {
  vendor: { icon: Factory, label: 'portal.vendor', blurb: 'portal.vendorBlurb', tint: 'peach' },
  exporter: { icon: Briefcase, label: 'portal.exporter', blurb: 'portal.exporterBlurb', tint: 'sky' },
  client: { icon: PackageCheck, label: 'portal.client', blurb: 'portal.clientBlurb', tint: 'lime' },
};
