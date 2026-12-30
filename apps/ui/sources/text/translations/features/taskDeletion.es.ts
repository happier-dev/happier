import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: '¿Eliminar esta fase?',
    jobTitle: '¿Eliminar este trabajo?',
    canStart: ({ count, names }) => count === 1 ? `Entonces podrá empezar 1 tarea: ${names}.` : `Entonces podrán empezar ${count} tareas: ${names}.`,
    andMore: ({ count }) => `${count} más`,
    stayIn: ({ count, title }) => count === 1 ? `Su tarea se queda en ${title}.` : `Sus ${count} tareas se quedan en ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'Su tarea se queda en tu lista.' : `Sus ${count} tareas se quedan en tu lista.`,
    incomplete: 'Algunas tareas no se pueden abrir aquí, así que puede haber más que dependan de ella.',
}, {
    makeTask: 'Convertir en tarea',
    made: 'Este paso ya es una tarea',
    failed: 'No se pudo convertir este paso en tarea. No se guardó nada.',
});
