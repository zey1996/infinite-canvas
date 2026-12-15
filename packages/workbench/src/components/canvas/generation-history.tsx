import { useEffect, useState } from "react";
import type { GenerationVersion, VersionAsset } from "@infinite-canvas/shared/canvas/schema/canvas";
import { MediaPlayer } from "@workbench/components/media-player";
import { readImageBlob } from "@workbench/services/image-storage";
import { CanvasDialog } from "./canvas-dialog";

const statusLabels = { success: "已完成", partial: "部分完成", error: "失败", stopped: "已停止", paused: "已暂停", pending: "生成中" };
const kinds = { image: "图片", video: "视频", audio: "音频", text: "文本" };

export function GenerationHistory({ versions, selected, onClose }: { versions: GenerationVersion[]; selected?: string; onClose: () => void }) {
    const [id, setId] = useState(selected);
    const version = versions.find(item => item.id === id) ?? versions.at(-1);
    if (!version) return null;
    return <CanvasDialog open title="生成版本" width={760} onClose={onClose}>
        <div className="mt-4 grid gap-4 text-sm sm:grid-cols-[156px_1fr]">
            <nav aria-label="历史版本" className="flex max-h-[60vh] gap-1 overflow-auto sm:flex-col">
                {versions.slice().reverse().map((item, index) => (
                    <button key={item.id} type="button" aria-pressed={version.id === item.id} onClick={() => setId(item.id)}
                        className="shrink-0 rounded-md p-2 text-left hover:bg-accent aria-pressed:bg-accent">
                        V{versions.length - index} · {kinds[item.mode]} · {statusLabels[item.status]}
                        <span className="mt-1 block text-xs text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</span>
                    </button>
                ))}
            </nav>
            <section key={version.id} className="max-h-[60vh] min-w-0 space-y-4 overflow-auto break-words pr-2">
                {version.error && <p className="text-destructive">{version.error}</p>}
                <Assets label="生成结果" items={version.outputs} />
                <div><h4 className="mb-1 font-medium">提示词</h4><p className="whitespace-pre-wrap">{version.prompt || "无"}</p></div>
                {version.submitted !== version.prompt && <details><summary className="cursor-pointer">实际提交的提示词</summary><p className="mt-2 whitespace-pre-wrap">{version.submitted}</p></details>}
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                    {Object.entries(version.settings).map(([name, value]) => <div key={name} className="contents"><dt className="text-muted-foreground">{name}</dt><dd>{value}</dd></div>)}
                </dl>
                <Assets label="参考素材" items={version.inputs} />
            </section>
        </div>
    </CanvasDialog>;
}

function Assets({ label, items }: { label: string; items: VersionAsset[] }) {
    if (!items.length) return null;
    const counts = { image: 0, video: 0, audio: 0, text: 0 };
    return <div className="space-y-2"><h4 className="font-medium">{label}</h4>
        {items.map((asset, i) => <figure key={i}>
            <figcaption className="mb-1 text-xs text-muted-foreground">{kinds[asset.kind]} {++counts[asset.kind]} · {asset.name}</figcaption>
            {asset.kind === "text" ? <p className="whitespace-pre-wrap">{asset.text}</p> : asset.kind === "image" ? <VersionImage asset={asset} /> :
                <MediaPlayer source={{ kind: asset.kind, storageKey: asset.storageKey, url: asset.url }} />}
        </figure>)}
    </div>;
}

function VersionImage({ asset }: { asset: VersionAsset }) {
    const [src, setSrc] = useState<string>();
    useEffect(() => {
        const controller = new AbortController();
        let url: string | undefined;
        void readImageBlob(asset.storageKey, asset.url, { signal: controller.signal }).then(blob => {
            if (!controller.signal.aborted) setSrc(url = URL.createObjectURL(blob));
        }).catch(() => { if (!controller.signal.aborted) setSrc(""); });
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [asset.storageKey, asset.url]);
    return src ? <img className="max-h-72 max-w-full rounded-md object-contain" src={src} alt={asset.name} /> : <span>{src === "" ? "图片不可用" : "正在加载…"}</span>;
}
