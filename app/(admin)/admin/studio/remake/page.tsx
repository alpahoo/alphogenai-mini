import { requireAdminPage } from "@/lib/admin/require-admin-page";
import { RemakePanel } from "@/components/studio/remake-panel";

export const metadata = { title: "Viggle Remake · AlphoGen admin" };
export const dynamic = "force-dynamic";

export default async function RemakePage() {
  await requireAdminPage();
  return <RemakePanel />;
}
