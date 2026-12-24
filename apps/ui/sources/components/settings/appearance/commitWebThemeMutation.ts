export async function commitWebThemeMutation(mutation: () => void | Promise<void>): Promise<void> {
    await mutation();
}
