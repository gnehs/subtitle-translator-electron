declare module "ass-parser" {
  const parse: (input: string) => unknown;
  export default parse;
}

declare module "ass-stringify" {
  const stringify: (sections: readonly unknown[]) => string;
  export default stringify;
}
