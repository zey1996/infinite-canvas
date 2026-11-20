export const NODE_REFERENCE_PATTERN = /@\[node:([^\]]+)\]/g;
export const NODE_MENTION_QUERY_PATTERN = /@([^@\r\n]*)$/;

export function nodeReferenceToken(nodeId: string) {
    return `@[node:${nodeId}]`;
}

export function getNamedReferenceIds(prompt: string) {
    return Array.from(prompt.matchAll(NODE_REFERENCE_PATTERN), (match) => match[1]);
}
