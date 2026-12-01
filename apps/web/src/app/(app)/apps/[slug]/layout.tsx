import type { ReactNode } from 'react';
import { CustomAppsProvider } from '@/components/AppPage';
import { currentUser } from '@/lib/current-user';
import { publishedApps } from '@/lib/custom-apps-db';

/** An app page's change-app picker lists the workspace's published custom apps too, as the Apps index does. */
export default async function AppSlugLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  return <CustomAppsProvider apps={user?.workspaceId ? await publishedApps(user.workspaceId) : []}>{children}</CustomAppsProvider>;
}
