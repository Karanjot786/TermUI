<p align="center">
  <a href="https://www.termui.io"><img src="https://www.termui.io/brand/banner-adapters@2x.png" alt="@termuijs/adapters: adapters that bring popular CLI libraries into TermUI" width="100%"></a>
</p>

# @termuijs/adapters

Hooks that bring popular CLI libraries into [TermUI](https://www.termui.io), the TypeScript framework for terminal UIs with JSX and hooks, without React.

Each adapter wraps one library and loads it only when you call the hook. The libraries are optional peer dependencies: install the ones you use.

```sh
npm install @termuijs/adapters
```

## Hooks

| Hook | Library | What it gives you |
|---|---|---|
| `useAI` | `openai`, `@anthropic-ai/sdk` | Streaming chat completions |
| `useClipboard` | `clipboardy` | Read and write the system clipboard |
| `useConf` | `conf` | Persistent app config |
| `useDotenv` | `dotenv` | Values from a `.env` file |
| `useExeca` | `execa` | Run a process and read its output |
| `useGit` | `simple-git` | Repository status, log and branches |
| `useGitHub` | `@octokit/rest` | Issues, pull requests and repos |
| `useKeychain` | `keytar` | Secrets from the OS keychain |
| `useLocalStorage` | built in | Small key-value store in the TermUI config folder |
| `useOpen` | `open` | Open a URL or file in the default app |

The package also has adapters for `chalk` and `zod`.

## Docs

- [Adapters overview](https://www.termui.io/docs/adapters/overview)
- [All TermUI docs](https://www.termui.io/docs)

## License

MIT
