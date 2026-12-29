import { ReplaceStudio } from "@/components/simplijutsu/replace-studio";
import { simplijutsuEnabled } from "@/lib/simplijutsu/server";
import { requireAdminPage } from "@/lib/admin/require-admin-page";

export const metadata = { title: "Studio Remplacer · AlphoGen admin" };
export const dynamic = "force-dynamic";

export default async function ReplacePage() {
  await requireAdminPage();
  return <ReplaceStudio live={simplijutsuEnabled()} />;
}
