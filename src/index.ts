export function greet(name: string): string {
  return `hello, ${name}`;
}

if (import.meta.main) {
  console.log(greet("world"));
}
