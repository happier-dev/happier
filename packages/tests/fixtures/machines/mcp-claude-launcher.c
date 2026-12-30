#include <stdio.h>
#include <unistd.h>

/* The journey injects the stand-in source at compile time so placement can
 * transfer one native executable. The image provides the Node runtime. */
int main(int argc, char **argv) {
    char *args[argc + 5];
    args[0] = "node";
    args[1] = "-e";
    args[2] = (char *)script;
    args[3] = "--";
    for (int i = 0; i < argc; i++) args[i + 4] = argv[i];
    args[argc + 4] = NULL;
    execvp(args[0], args);
    perror("start the Claude stand-in");
    return 127;
}
