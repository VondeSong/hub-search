import { lazy, Suspense, useRef } from "react";
import type { ComponentProps } from "react";
import type { BehaviorSettingsSection } from "./BehaviorSettingsSection";
import type { DisplaySettingsSection } from "./DisplaySettingsSection";
import type { IndexMaintenanceSettingsSection } from "./IndexMaintenanceSettingsSection";
import type { ManagedSpacesSection } from "./ManagedSpacesSection";
import type { SettingsCategory } from "./SettingsDialog";
import type { SettingsConnectionsSection } from "./SettingsConnectionsSection";
import type { StorageSyncSettingsSection } from "./StorageSyncSettingsSection";
import { MobileSettingsLibraries } from "./MobileSettingsLibraries";
import type { MobileSettingsPage } from "./useMobileOverlayHistory";

const LazyBehaviorSettingsSection = lazy(() => import("./BehaviorSettingsSection").then((module) => ({ default: module.BehaviorSettingsSection })));
const LazyDisplaySettingsSection = lazy(() => import("./DisplaySettingsSection").then((module) => ({ default: module.DisplaySettingsSection })));
const LazyIndexMaintenanceSettingsSection = lazy(() => import("./IndexMaintenanceSettingsSection").then((module) => ({ default: module.IndexMaintenanceSettingsSection })));
const LazyManagedSpacesSection = lazy(() => import("./ManagedSpacesSection").then((module) => ({ default: module.ManagedSpacesSection })));
const LazyMcpSettingsSection = lazy(() => import("./McpSettingsSection").then((module) => ({ default: module.McpSettingsSection })));
const LazyCodexSuiteSettings = lazy(() => import("./CodexSuiteSettings").then((module) => ({ default: module.CodexSuiteSettings })));
const LazySettingsConnectionsSection = lazy(() => import("./SettingsConnectionsSection").then((module) => ({ default: module.SettingsConnectionsSection })));
const LazyStorageSyncSettingsSection = lazy(() => import("./StorageSyncSettingsSection").then((module) => ({ default: module.StorageSyncSettingsSection })));
const LazyCloudSyncSettingsSection = lazy(() => import("./CloudSyncSettingsSection").then((module) => ({ default: module.CloudSyncSettingsSection })));

export type SettingsContentProps = {
  category: SettingsCategory;
  mobilePage?: MobileSettingsPage | null;
  onOpenMobilePage?: (page: MobileSettingsPage) => void;
  managedSpaces: ComponentProps<typeof ManagedSpacesSection>;
  storageSync: ComponentProps<typeof StorageSyncSettingsSection>;
  display: ComponentProps<typeof DisplaySettingsSection>;
  behavior: ComponentProps<typeof BehaviorSettingsSection>;
  indexMaintenance: ComponentProps<typeof IndexMaintenanceSettingsSection>;
  connections: ComponentProps<typeof SettingsConnectionsSection>;
};

export function SettingsContent({
  category,
  mobilePage,
  onOpenMobilePage,
  managedSpaces,
  storageSync,
  display,
  behavior,
  indexMaintenance,
  connections,
}: SettingsContentProps) {
  const visitedCategories = useRef(new Set<SettingsCategory>());
  visitedCategories.current.add(category);
  const visited = visitedCategories.current;
  const mobileLibrary = mobilePage?.library;
  const libraryDetail = mobileLibrary?.kind === "detail" ? mobileLibrary.id : null;
  const mobileLibraryList = mobilePage?.category === "libraries" && !mobileLibrary;
  const managed = libraryDetail === null ? managedSpaces.spaces : managedSpaces.spaces.filter(space => space.id === libraryDetail);

  return (
    <>
      {mobileLibraryList && <MobileSettingsLibraries
        spaces={managedSpaces.spaces}
        indexStatus={managedSpaces.indexStatus}
        libraryRuntime={managedSpaces.libraryRuntime}
        renderLibraryIcon={managedSpaces.renderLibraryIcon}
        onOpen={id => onOpenMobilePage?.({ category: "libraries", library: { kind: "detail", id } })}
        onAdd={() => onOpenMobilePage?.({ category: "libraries", library: { kind: "connect" } })}
      />}
      {visited.has("libraries") && (!mobilePage || libraryDetail !== null) && <Suspense fallback={<CategoryLoading category="libraries" />}>
        {libraryDetail !== null && managed.length === 0
          ? <p className="mobile-settings-note" role="status">此资料库已移除。</p>
          : <LazyManagedSpacesSection
              {...managedSpaces}
              spaces={managed}
              mobileDetail={libraryDetail !== null}
              onReconnect={libraryDetail === null ? undefined : space =>
                onOpenMobilePage?.({ category: "libraries", library: { kind: "connect", provider: space.provider } })}
            />}
      </Suspense>}
      <div className="background-settings settings-content-panels">
        {visited.has("cloud") && <Suspense fallback={<CategoryLoading category="cloud" />}>
          <LazyCloudSyncSettingsSection active={category === "cloud"} />
        </Suspense>}
        {visited.has("display") && <Suspense fallback={<CategoryLoading category="display" />}>
          <LazyDisplaySettingsSection {...display} />
        </Suspense>}
        {visited.has("behavior") && <Suspense fallback={<CategoryLoading category="behavior" />}>
          <LazyBehaviorSettingsSection {...behavior} />
        </Suspense>}
        {!behavior.runtimeCapabilities.mobile && visited.has("mcp") && <Suspense fallback={<CategoryLoading category="mcp" />}>
          <LazyMcpSettingsSection />
        </Suspense>}
        {!behavior.runtimeCapabilities.mobile && category === "codex" && <Suspense fallback={<CategoryLoading category="codex" />}>
          <LazyCodexSuiteSettings />
        </Suspense>}
        {visited.has("index") && <Suspense fallback={<CategoryLoading category="index" />}>
          <LazyStorageSyncSettingsSection
            {...storageSync}
            advancedSettings={<LazyIndexMaintenanceSettingsSection {...indexMaintenance} />}
          />
        </Suspense>}
      </div>
      {visited.has("libraries") && (!mobilePage || mobileLibrary?.kind === "connect") && <Suspense fallback={<CategoryLoading category="libraries" />}>
        <LazySettingsConnectionsSection {...connections} preferredProvider={mobileLibrary?.kind === "connect" ? mobileLibrary.provider : undefined} />
      </Suspense>}
    </>
  );
}

function CategoryLoading({ category }: { category: SettingsCategory }) {
  return <div className={`settings-category settings-category-loading ${category}`} role="status">正在载入设置…</div>;
}
