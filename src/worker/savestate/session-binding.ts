export type SessionBinding<Policy extends `@transient(${string})` | `@refuse(${string})` | `@participant(${string})`, Value> =
    Policy extends "@transient()" | "@refuse()" | "@participant()" ? never : Value;
