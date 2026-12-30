# Attachments

The files waiting in a composer (chat, phone terminal), each with a small x. Prop `id`: the session.

Attaching only saves the file on the machine (`pasteSave`); nothing is typed into the session until the message
is sent, with the paths in `files`. So the x just drops the entry. The list is kept per session in
`lib/stores/attachments.svelte.ts` (survives switching views and a reload).
