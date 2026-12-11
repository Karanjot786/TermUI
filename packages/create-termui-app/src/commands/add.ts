// `create-termui-app add` used to duplicate `termuijs add` (registry fetch,
// package-manager detection, path guards). It now points to the real command.

export interface AddCommandOptions {
    component: string;
    dir?: string;
    dryRun?: boolean;
    yes?: boolean;
}

/** The `termuijs add` command line equivalent to these options. */
export function termuijsAddCommand(options: AddCommandOptions): string {
    const parts = ['npx', 'termuijs', 'add'];
    if (options.component.trim()) parts.push(options.component.trim());
    if (options.dir) parts.push('--dir', options.dir);
    if (options.dryRun) parts.push('--dry-run');
    if (options.yes) parts.push('--yes');
    return parts.join(' ');
}

export async function runAddCommand(options: AddCommandOptions): Promise<void> {
    process.stderr.write(
        `'create-termui-app add' has moved to the termuijs CLI. Run:\n\n  ${termuijsAddCommand(options)}\n\n`,
    );
    process.exitCode = 1;
}
