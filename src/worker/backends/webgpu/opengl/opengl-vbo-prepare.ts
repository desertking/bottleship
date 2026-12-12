import type { OpenGLVboGpuFrame } from "../../../modules/opengl32/deferred-vbo-gpu-frame";
import { VERT_FLOATS } from "../../../modules/opengl32/context";
import { glVboPrepareShader } from "./opengl-vbo-prepare-shader";

/** Buffers belong to one render-worker OpenGL slot, with one ordered GPU submission stream. */
export class OpenGLVboPrepare {
    private readonly buffers: (GPUBuffer | undefined)[] = new Array(6);
    private bindGroup?: GPUBindGroup;

    private constructor(private readonly device: GPUDevice, private readonly pipeline: GPUComputePipeline) {}

    static async create(device: GPUDevice): Promise<OpenGLVboPrepare | null> {
        if (device.limits.maxStorageBuffersPerShaderStage < 6
            || device.limits.maxStorageBufferBindingSize < 48 * 1024 * 1024
            || device.limits.maxComputeWorkgroupsPerDimension < 8192) return null;
        try {
            const module = device.createShaderModule({ code: glVboPrepareShader });
            const pipeline = await device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "prepare" } });
            return new OpenGLVboPrepare(device, pipeline);
        } catch {
            return null;
        }
    }

    encode(encoder: GPUCommandEncoder, frame: OpenGLVboGpuFrame): { vertices: GPUBuffer; directions: GPUBuffer } {
        const source = this.ensureBuffer(0, frame.sourceCapacity || frame.source.byteLength, GPUBufferUsage.COPY_DST);
        if (frame.source.byteLength > 0) {
            this.device.queue.writeBuffer(source, frame.sourceWriteOffset, frame.source.buffer, frame.source.byteOffset, frame.source.byteLength);
        }
        const inputs = [frame.clip, frame.draws, frame.groups];
        for (let slot = 0; slot < inputs.length; slot++) {
            const data = inputs[slot];
            const buffer = this.ensureBuffer(slot + 1, data.byteLength, GPUBufferUsage.COPY_DST);
            this.device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
        }
        const vertices = this.ensureBuffer(4, frame.vertexCount * VERT_FLOATS * 4, GPUBufferUsage.VERTEX);
        const directions = this.ensureBuffer(5, frame.vertexCount * 2 * 4, GPUBufferUsage.VERTEX);
        this.bindGroup ??= this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries:
            this.buffers.map((buffer, binding) => ({ binding, resource: { buffer: buffer! } })) });
        const pass = encoder.beginComputePass();
        pass.setPipeline(this.pipeline);
        pass.setBindGroup(0, this.bindGroup);
        pass.dispatchWorkgroups(frame.groups.length / 2);
        pass.end();
        return { vertices, directions };
    }

    private ensureBuffer(slot: number, bytes: number, usage: GPUBufferUsageFlags): GPUBuffer {
        const current = this.buffers[slot];
        if (current && bytes <= current.size) return current;
        const size = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize,
            Math.max(bytes, (current?.size ?? 0) * 2, 1024));
        const buffer = this.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | usage });
        current?.destroy();
        this.buffers[slot] = buffer;
        this.bindGroup = undefined;
        return buffer;
    }

    destroy(): void {
        for (const buffer of this.buffers) buffer?.destroy();
        this.buffers.fill(undefined);
        this.bindGroup = undefined;
    }
}
