/* Native, bounded Unix socket client for PhoneBox shortcuts. No shell execution. */
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/time.h>
#include <unistd.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>

int main(int argc, char **argv) {
    const char *socket_path = NULL;
    if (argc >= 3 && !strcmp(argv[1], "--socket")) {
        socket_path = argv[2];
        argc -= 2;
        argv += 2;
    }
    if (argc < 2 || argc > 3) return 2;
    const char *command = argv[1];
    unsigned long long number = 0;
    if (!strcmp(command,"select") || !strcmp(command,"review") || !strcmp(command,"open-completed")) {
        if (argc != 3 || !argv[2][0] || strspn(argv[2],"0123456789") != strlen(argv[2])) return 2;
        char *end = NULL;
        errno = 0;
        number = strtoull(argv[2], &end, 10);
        if (errno || *end || number < 1 || number > 4294967295ULL) return 2;
    } else if (strcmp(command,"refresh") || argc != 2) return 2;
    const char *home = getenv("HOME");
    if (!home || !*home) return 2;
    struct sockaddr_un address = {0};
    address.sun_family = AF_UNIX;
    if (socket_path && socket_path[0] != '/') return 2;
    int length = socket_path ? snprintf(address.sun_path, sizeof(address.sun_path), "%s", socket_path) :
        snprintf(address.sun_path,sizeof(address.sun_path),
                 "%s/Library/Application Support/PhoneBox/OrcaSessions/bridge.sock",home);
    if (length < 0 || length >= (int)sizeof(address.sun_path)) return 2;
    signal(SIGPIPE, SIG_IGN);
    int connection = socket(AF_UNIX,SOCK_STREAM,0);
    if (connection < 0) return 1;
    struct timeval timeout = {.tv_sec=15};
    setsockopt(connection,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout));
    setsockopt(connection,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout));
    if (connect(connection,(struct sockaddr *)&address,sizeof(address))) { close(connection); return 1; }
    char request[128];
    int size = snprintf(request,sizeof(request),"{\"command\":\"%s\",\"id\":%llu}\n",command,number);
    for (int sent=0;sent<size;) {
        ssize_t count = write(connection,request+sent,size-sent);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) { close(connection); return 1; }
        sent += count;
    }
    char reply[8193];
    size_t used = 0;
    while (used < sizeof(reply)-1) {
        ssize_t count = read(connection,reply+used,sizeof(reply)-1-used);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        used += count;
        if (memchr(reply,'\n',used)) break;
    }
    close(connection);
    reply[used]=0;
    if (!memchr(reply,'\n',used)) return 1;
    fputs(reply,stdout);
    return strstr(reply,"\"ok\": true") ? 0 : 1;
}
