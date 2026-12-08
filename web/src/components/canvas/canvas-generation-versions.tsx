import { Modal } from "antd";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { canvasThemes } from "@/lib/canvas-theme";
import { resolveVersionAsset } from "@/lib/canvas/canvas-generation-versions";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasGenerationVersion, CanvasVersionAsset } from "@/types/canvas";

export function CanvasGenerationVersions({ title, versions, initialId, onClose }: { title: string; versions: CanvasGenerationVersion[]; initialId?: string; onClose: () => void }) {
    const { t, i18n } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [id, setId] = useState<string | undefined>(initialId);
    const current = versions.find((version) => version.id === id) ?? versions.at(-1);
    useEffect(() => {
        if (initialId) setId(initialId);
    }, [initialId]);
    const formatter = new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "medium" });
    return (
        <Modal open onCancel={onClose} footer={null} width={780} title={`${t("canvas.versions.title")} · ${title}`}>
            <div className="grid gap-4 sm:grid-cols-[168px_minmax(0,1fr)]">
                <nav aria-label={t("canvas.versions.title")} className="thin-scrollbar flex max-h-28 flex-col gap-1 overflow-auto pr-1 sm:max-h-[65vh]">
                    {versions.map((version, index) => (
                        <button key={version.id} type="button" aria-pressed={current?.id === version.id}
                            className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/10"
                            style={current?.id === version.id ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}
                            onClick={() => setId(version.id)}>
                            <span className="font-medium">{t("canvas.versions.number", { index: index + 1 })} · {t(`canvas.versions.status.${version.status}`)}</span>
                            <span className="tabular-nums opacity-70">{formatter.format(new Date(version.createdAt))}</span>
                        </button>
                    )).reverse()}
                </nav>
                {current ? (
                    <div key={current.id} className="thin-scrollbar max-h-[65vh] min-w-0 space-y-4 overflow-auto pr-2">
                        {current.error ? <p role="alert" className="text-sm">{current.error}</p> : null}
                        {current.outputs?.length ? (
                            <section className="space-y-2">
                                <h3 className="text-sm font-medium">{t("canvas.versions.outputs")}</h3>
                                {current.outputs.map((asset, index) => <VersionAsset key={index} asset={asset} output />)}
                            </section>
                        ) : null}
                        <section className="space-y-2 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                            <h3 className="text-sm font-medium">{t("canvas.versions.prompt")}</h3>
                            <p className="whitespace-pre-wrap break-words text-sm">{current.draftPrompt || current.prompt}</p>
                            {current.draftPrompt && current.draftPrompt !== current.prompt ? (
                                <details className="text-xs">
                                    <summary className="cursor-pointer">{t("canvas.versions.effectivePrompt")}</summary>
                                    <p className="mt-1 whitespace-pre-wrap break-words">{current.prompt}</p>
                                </details>
                            ) : null}
                        </section>
                        {current.inputs.length ? (
                            <section className="space-y-2 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                                <h3 className="text-sm font-medium">{t("canvas.references.title")}</h3>
                                {current.inputs.map((asset, index) => <VersionAsset key={index} asset={asset} />)}
                            </section>
                        ) : null}
                        <section className="space-y-2 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                            <h3 className="text-sm font-medium">{t("canvas.versions.config")}</h3>
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                                {Object.entries(current.config).map(([key, value]) => value !== "" ? (
                                    <div className="contents" key={key}>
                                        <dt style={{ color: theme.node.muted }}>{t(`canvas.versions.fields.${key}`, { defaultValue: key })}</dt>
                                        <dd className="whitespace-pre-wrap break-words">{value}</dd>
                                    </div>
                                ) : null)}
                            </dl>
                        </section>
                    </div>
                ) : <p className="text-sm" style={{ color: theme.node.muted }}>{t("canvas.versions.empty")}</p>}
            </div>
        </Modal>
    );
}

function VersionAsset({ asset, output = false }: { asset: CanvasVersionAsset; output?: boolean }) {
    const { t } = useTranslation();
    const [url, setUrl] = useState<string>();
    const [open, setOpen] = useState(output);
    useEffect(() => {
        if (!open || asset.kind === "text") return;
        let active = true;
        void resolveVersionAsset(asset).then((value) => { if (active) setUrl(value); }).catch(() => { if (active) setUrl(""); });
        return () => { active = false; };
    }, [asset, open]);
    const label = asset.index ? t(`canvas.references.slots.${asset.kind}`, { index: asset.index }) + " · " + asset.name : asset.name;
    return (
        <div className="min-w-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
                {output ? <span className="min-w-0 truncate">{label}</span> : <button type="button" aria-expanded={open} className="min-w-0 truncate text-left hover:opacity-70" onClick={() => setOpen((value) => !value)}>{label}</button>}
                {url ? <a href={url} download aria-label={t("common.download")} title={t("common.download")}><Download className="size-3.5" /></a> : null}
            </div>
            {open ? asset.kind === "text" ? <div className="whitespace-pre-wrap break-words text-sm">{asset.text}</div>
                : !url ? <p className="text-xs opacity-60">{t(url === undefined ? "canvas.versions.loadingAsset" : "canvas.versions.missingAsset")}</p>
                : asset.kind === "video" ? <video src={url} controls preload="metadata" className="max-h-72 w-full rounded-lg" />
                : asset.kind === "audio" ? <audio src={url} controls preload="metadata" className="w-full" />
                : <img src={url} alt={asset.name} className="max-h-72 w-full rounded-lg object-contain" /> : null}
        </div>
    );
}
