export interface ReExecRequest {
    hasPayload: boolean;
    imagePath?: string;
    patches: number;
    inWorkerFlag: unknown;
}

export function restartSelfInWorker(request: ReExecRequest): boolean {
    return request.hasPayload && !request.imagePath && request.patches === 0 && request.inWorkerFlag === true;
}
