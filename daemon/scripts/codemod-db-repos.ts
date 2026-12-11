import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = process.cwd();
const formatHost: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: (fileName) => fileName,
  getCurrentDirectory: () => root,
  getNewLine: () => '\n',
};
const configPath = path.join(root, 'tsconfig.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.formatDiagnostic(config.error, formatHost));

const parsed = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  root,
  { noEmit: true, rootDir: undefined, include: ['src/**/*.ts', 'tests/**/*.ts', 'scripts/**/*.ts'] },
  configPath,
);
const fileNames = ts.sys.readDirectory(
  root,
  ['.ts'],
  ['node_modules', 'dist'],
  ['src/**/*.ts', 'tests/**/*.ts', 'scripts/**/*.ts'],
);
const program = ts.createProgram(fileNames, {
  ...parsed.options,
  noEmit: true,
  rootDir: undefined,
});
const checker = program.getTypeChecker();

const repoFiles = fs
  .readdirSync(path.join(root, 'src/db/repos'))
  .filter((file) => file !== 'base.ts' && file.endsWith('.ts'));
const methodToRepo = new Map<string, string>();
const repoProperties = new Set<string>();
for (const file of repoFiles) {
  const fullPath = path.join(root, 'src/db/repos', file);
  const source = ts.createSourceFile(
    fullPath,
    fs.readFileSync(fullPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const repoProperty = path.basename(file, '.ts') === 'scheduled-tasks'
    ? 'scheduledTasks'
    : path.basename(file, '.ts').replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
  repoProperties.add(repoProperty);
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement)) continue;
    for (const member of statement.members) {
      if (ts.isMethodDeclaration(member) && member.name) {
        methodToRepo.set(member.name.getText(source), repoProperty);
      }
    }
  }
}

const replacements = new Map<
  string,
  Array<{ position: number; text: string; preview: string }>
>();
const isDbType = (type: ts.Type): boolean => {
  if (type.isUnion()) return type.types.some(isDbType);
  const symbol = type.aliasSymbol ?? type.getSymbol();
  return symbol?.getName() === 'Db';
};
const alreadyUsesRepo = (expression: ts.Expression): boolean =>
  ts.isPropertyAccessExpression(expression) && repoProperties.has(expression.name.text);

for (const sourceFile of program.getSourceFiles()) {
  if (sourceFile.isDeclarationFile) continue;
  const relative = path.relative(root, sourceFile.fileName);
  if (relative.startsWith('src/db/db.ts') || relative.startsWith('src/db/repos/')) continue;

  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      methodToRepo.has(node.name.text)
    ) {
      const receiverType = checker.getNonNullableType(
        checker.getTypeAtLocation(node.expression),
      );
      if (
        !alreadyUsesRepo(node.expression) &&
        isDbType(receiverType)
      ) {
        const position = node.name.getStart(sourceFile);
        const line = sourceFile.getLineAndCharacterOfPosition(position).line + 1;
        const list = replacements.get(sourceFile.fileName) ?? [];
        list.push({
          position,
          text: `${methodToRepo.get(node.name.text)!}.`,
          preview: `${relative}:${line}: ${node.getText(sourceFile)}`,
        });
        replacements.set(sourceFile.fileName, list);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

const write = process.argv.includes('--write');
for (const [fileName, edits] of replacements) {
  if (!write) {
    for (const edit of edits) console.log(edit.preview);
    continue;
  }
  let text = fs.readFileSync(fileName, 'utf8');
  for (const edit of edits.sort((a, b) => b.position - a.position)) {
    text = text.slice(0, edit.position) + edit.text + text.slice(edit.position);
  }
  fs.writeFileSync(fileName, text);
}

console.log(
  `${write ? 'updated' : 'would update'} ${replacements.size} file(s)`,
);
