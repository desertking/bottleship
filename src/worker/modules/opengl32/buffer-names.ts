import type { GLBufferExports } from "./buffer-objects";

export const BUFFER_EXPORT_NAMES: readonly (keyof GLBufferExports)[] = [
    "glBindBuffer", "glBindBufferARB",
    "glGenBuffers", "glGenBuffersARB",
    "glDeleteBuffers", "glDeleteBuffersARB",
    "glIsBuffer", "glIsBufferARB",
    "glBufferData", "glBufferDataARB",
    "glBufferSubData", "glBufferSubDataARB",
    "glGetBufferSubData", "glGetBufferSubDataARB",
    "glMapBuffer", "glMapBufferARB",
    "glUnmapBuffer", "glUnmapBufferARB",
    "glGetBufferParameteriv", "glGetBufferParameterivARB",
    "glGetBufferPointerv", "glGetBufferPointervARB",
];
