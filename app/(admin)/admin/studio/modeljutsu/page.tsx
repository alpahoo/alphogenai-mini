import { requireAdminPage } from "@/lib/admin/require-admin-page";
import { ModelJutsuPanel } from "@/components/studio/modeljutsu-panel";

export const metadata = { title: "Model Jutsu · AlphoGen admin" };
export const dynamic = "force-dynamic";

export default async function ModelJutsuPage() {
  await requireAdminPage();
  return <ModelJutsuPanel />;
}
