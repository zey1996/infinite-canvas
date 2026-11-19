import type { PersistStorage, StateStorage, StorageValue } from "zustand/middleware";
import type { CanvasProject, CanvasStore } from "./use-canvas-store";

type CanvasValue = StorageValue<CanvasStore>;
type CanvasMeta = { version: 1; stateVersion: number; projectIds: string[]; deletedProjects: CanvasStore["deletedProjects"] };

// Keep the legacy record untouched; a committed manifest is authoritative after migration.
export function createCanvasStorage(store: StateStorage, name: string) {
    const metaKey = `${name}:meta`;
    const projectKey = (id: string) => `${name}:project:${id}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let queuedValue: CanvasValue | null = null;
    let persistedValue: CanvasValue | null = null;
    let persistedProjects = new Map<string, CanvasProject>();
    let writeQueue: Promise<void> = Promise.resolve();
    let ready = false;

    async function writeSnapshot(value: CanvasValue) {
        const { projects, deletedProjects } = value.state;
        await Promise.all(projects.filter((project) => persistedProjects.get(project.id) !== project).map((project) => store.setItem(projectKey(project.id), JSON.stringify(project))));
        const previous = persistedValue?.state;
        if (!previous || persistedValue?.version !== value.version || previous.deletedProjects !== deletedProjects || previous.projects.length !== projects.length || projects.some((project, index) => project.id !== previous.projects[index].id)) {
            const meta: CanvasMeta = { version: 1, stateVersion: value.version ?? 0, projectIds: projects.map((project) => project.id), deletedProjects };
            await store.setItem(metaKey, JSON.stringify(meta));
        }
        // Remove deleted records only after the manifest no longer references them.
        const nextProjects = new Map(projects.map((project) => [project.id, project]));
        await Promise.all([...persistedProjects.keys()].filter((id) => !nextProjects.has(id)).map((id) => store.removeItem(projectKey(id))));
        persistedProjects = nextProjects;
        persistedValue = value;
    }

    function flush() {
        if (timer) clearTimeout(timer);
        timer = null;
        const value = queuedValue;
        if (!ready || !value) return writeQueue;
        // Serialize writes, recover the queue after errors, and retain the newest snapshot for retry.
        writeQueue = writeQueue.catch(() => undefined).then(async () => {
            if (persistedValue?.state.projects === value.state.projects && persistedValue?.state.deletedProjects === value.state.deletedProjects) return;
            await writeSnapshot(value);
        });
        return writeQueue;
    }

    const storage: PersistStorage<CanvasStore> = {
        getItem: async () => {
            if (ready) await flush();
            ready = false;
            const rawMeta = await store.getItem(metaKey);
            let value: CanvasValue | null = null;
            if (rawMeta != null) {
                const meta = JSON.parse(rawMeta) as CanvasMeta;
                if (meta.version !== 1 || meta.stateVersion !== 0 || !Array.isArray(meta.projectIds) || !meta.projectIds.every((id) => typeof id === "string") || new Set(meta.projectIds).size !== meta.projectIds.length || !Array.isArray(meta.deletedProjects)) throw new Error("Invalid canvas storage manifest; existing data was not overwritten.");
                const projects = await Promise.all(meta.projectIds.map(async (id) => {
                    const raw = await store.getItem(projectKey(id));
                    const project = raw ? JSON.parse(raw) as CanvasProject : null;
                    if (!project || project.id !== id) throw new Error(`Missing or invalid canvas project: ${id}`);
                    return project;
                }));
                value = { state: { projects, deletedProjects: meta.deletedProjects } as CanvasStore, version: meta.stateVersion };
            } else {
                const legacy = await store.getItem(name);
                if (legacy != null) {
                    value = JSON.parse(legacy) as CanvasValue;
                    if ((value.version ?? 0) !== 0 || !Array.isArray(value.state?.projects) || !value.state.projects.every((project) => typeof project?.id === "string") || new Set(value.state.projects.map((project) => project.id)).size !== value.state.projects.length || !Array.isArray(value.state?.deletedProjects)) throw new Error("Invalid legacy canvas storage; existing data was not overwritten.");
                    // Commit the manifest last; interruption leaves the original record available.
                    persistedValue = null;
                    persistedProjects.clear();
                    await writeSnapshot(value);
                }
            }
            queuedValue = persistedValue = value;
            persistedProjects = new Map(value?.state.projects.map((project) => [project.id, project]) ?? []);
            ready = true;
            return value;
        },
        setItem: (_name, value) => {
            if (!ready || (queuedValue?.state.projects === value.state.projects && queuedValue?.state.deletedProjects === value.state.deletedProjects)) return;
            queuedValue = value;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                void flush().catch((error) => console.error("Failed to save canvas projects", error));
            }, 400);
        },
        removeItem: () => {
            if (timer) clearTimeout(timer);
            timer = null;
            const queuedIds = queuedValue?.state.projects.map((project) => project.id) ?? [];
            queuedValue = null;
            writeQueue = writeQueue.catch(() => undefined).then(async () => {
                await store.removeItem(name);
                await store.removeItem(metaKey);
                await Promise.all([...new Set([...persistedProjects.keys(), ...queuedIds])].map((id) => store.removeItem(projectKey(id))));
                persistedProjects.clear();
                persistedValue = null;
            });
            return writeQueue;
        },
    };
    return { storage, flush };
}
