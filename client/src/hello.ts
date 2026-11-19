// "Say hello": the one-tap way into a conversation with the being, from its name tag.

/** The greeting that waits, selected, in the message box: send it as it is, or type over it. */
export const helloText = (name?: string): string => (name?.trim() ? `Hello, ${name.trim()}!` : 'Hello!');
