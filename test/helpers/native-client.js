import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const browserReact = {
  name: 'fixture-react',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:-dom|\/jsx-runtime)?$/ }, args => ({ path: args.path, namespace: 'fixture-react' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture-react' }, args => ({
      contents: args.path === 'react/jsx-runtime'
        ? 'exports.Fragment = window.React.Fragment; exports.jsx = exports.jsxs = (type, props, key) => window.React.createElement(type, {...props, key});'
        : 'module.exports = window.' + (args.path === 'react' ? 'React' : 'ReactDOM') + ';',
    }));
  },
};

/** Replace one module with a fixture body, tagged with the loader its contents need. */
function stubs(entries) {
  return {
    name: 'fixture-stubs',
    setup(builder) {
      const paths = Object.keys(entries);
      const filter = new RegExp('^(?:' + paths.map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$');
      builder.onResolve({ filter }, args => ({ path: args.path, namespace: 'fixture-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture-stub' }, args => entries[args.path]);
    },
  };
}

/** Directory of an installed package, independent of which entry its exports map. */
function packageRoot(name) {
  return dirname(require.resolve(name + '/package.json'));
}

async function bundle(contents, resolveDir, plugins = []) {
  const result = await build({
    stdin: { contents, resolveDir }, bundle: true, format: 'iife', write: false, jsx: 'automatic',
    outfile: 'fixture.js', loader: { '.css': 'local-css' }, plugins: [browserReact, ...plugins],
  });
  return {
    js: result.outputFiles.find(file => file.path.endsWith('.js')).text,
    css: result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '',
  };
}

/**
 * Bundle the published UI the plugin attaches to: DSH's own primitives and the
 * native composer. Both are read from the package's TypeScript sources with
 * only the editor and the surrounding services replaced, so the fixture renders
 * the real components instead of lookalikes.
 */
export async function nativeClientFixture() {
  const primitives = packageRoot('@deepseek-ai/dsh-client-ui-primitives');
  const source = path => join(primitives, 'src/client', path);

  const ui = await bundle(`
    import { Button } from ${JSON.stringify(source('Button.tsx'))};
    import { InlineEditor } from ${JSON.stringify(source('InlineEditor.tsx'))};
    import { Menu, MenuItemButton } from ${JSON.stringify(source('Menu.tsx'))};
    import { Modal } from ${JSON.stringify(source('Modal.tsx'))};
    import { Toast } from ${JSON.stringify(source('Toast.tsx'))};
    import { Tooltip } from ${JSON.stringify(source('Tooltip.tsx'))};
    import { writeClipboard } from ${JSON.stringify(source('clipboard.ts'))};
    import { focusWithoutRing, isMobileDevice } from ${JSON.stringify(source('focus.ts'))};
    import * as icons from ${JSON.stringify(source('icons/index.tsx'))};
    window.NativeUI = { Button, InlineEditor, Menu, MenuItemButton, Modal, Toast, Tooltip, writeClipboard,
      focusWithoutRing, isMobileDevice,
      IconEditOutlineRegular: icons.IconEditOutlineRegular,
      IconRefreshOutlineRegular: icons.IconRefreshOutlineRegular,
      IconCopyOutlineRegular: icons.IconCopyOutlineRegular,
      IconCheckOutlineRegular: icons.IconCheckOutlineRegular,
      IconBranchOutlineRegular: icons.IconBranchOutlineRegular,
      IconTriangleRightFillRegular: icons.IconTriangleRightFillRegular,
      IconEllipsisOutlineRegular: icons.IconEllipsisOutlineRegular,
      IconWarningOutlineRegular: icons.IconWarningOutlineRegular,
      IconPlusOutlineMedium: icons.IconPlusOutlineMedium,
      IconPlusOutlineRegular: icons.IconPlusOutlineRegular };
  `, primitives);

  const conversation = packageRoot('@deepseek-ai/dsh-client-ui-conversation');
  const composerSource = path => join(conversation, 'src/client', path);
  const composer = await bundle(`
    import { InputBar } from ${JSON.stringify(composerSource('skeleton/InputBar.tsx'))};
    import { en } from ${JSON.stringify(composerSource('locales.ts'))};
    window.NativeInputBar = InputBar;
    window.NativeConversationLocale = en;
  `, conversation, [stubs({
    '@deepseek-ai/dsh-client-ui-primitives/client': { contents: 'module.exports = window.NativeUI;', loader: 'js' },
    '../input/editor/DraftEditor.tsx': { loader: 'tsx', contents: `
      import * as react from 'react';
      export function DraftEditor({editable, ariaLabel}) {
        const ref = react.useRef(null);
        const draft = window.fixture.useInput(input => input.draft);
        react.useLayoutEffect(() => {
          if (ref.current.textContent !== draft) ref.current.textContent = draft;
        }, [draft]);
        return react.createElement('div', {
          ref, role: 'textbox', 'aria-label': ariaLabel, contentEditable: editable,
          suppressContentEditableWarning: true, 'data-testid': 'native-draft',
          onInput: event => window.fixture.setInput({draft: event.currentTarget.textContent}),
        });
      }` },
    '../input/editor/view-binding.ts': { loader: 'ts', contents: `
      export const focusDraftEditor = () => {};
      export const installDraftFilePicker = () => () => {};
      export const installDraftKeyboardDismissal = () => () => {};
      export const installDraftKeymap = () => () => {};
      export const installDraftWheel = () => () => {};
      export const keepDraftFocus = event => event.preventDefault();
      export const revealDraftSelection = () => {};` },
    '../service.ts': { loader: 'ts', contents: `
      export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
      export const isImageMediaType = value => IMAGE_MEDIA_TYPES.includes(value);` },
    './ContextMeter.tsx': { contents: 'export const ContextMeter = () => null;', loader: 'tsx' },
    './control-row-layout.ts': { contents: 'export const observeControlRow = () => () => {};', loader: 'ts' },
    '../../submission-settings.ts': { loader: 'ts', contents: `
      export const BUSY_ENTER_FIELD = 'busyEnter';
      export const DEFAULT_BUSY_ENTER_BEHAVIOR = 'queue';` },
    '@deepseek-ai/dsh-client-store': { loader: 'ts', contents: `
      export const createSnapshotStore = initial => ({ getState: () => initial, subscribe: () => () => {} });` },
  })]);
  return {
    js: ui.js + '\n' + composer.js,
    css: ui.css + '\n' + composer.css,
  };
}
