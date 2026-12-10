// Mac 宿主通过已接受的 Unix socket 核验工具进程归属。进程号由内核提供。
#include <bsm/libbsm.h>
#include <errno.h>
#include <inttypes.h>
#include <libproc.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/proc_info.h>
#include <sys/socket.h>
#include <sys/un.h>

typedef struct {
    pid_t pid, parent;
    uint64_t started;
} identity;

static bool number(const char *value, uint64_t *out) {
    if (!*value || strspn(value, "0123456789") != strlen(value)) return false;
    errno = 0;
    *out = strtoull(value, NULL, 10);
    return errno == 0 && *out > 0;
}

static bool current(pid_t pid, identity *id) {
    struct proc_bsdinfo info = {0};
    if (pid <= 1 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)
        || info.pbi_pid != (uint32_t)pid || info.pbi_status == SZOMB) return false;
    id->pid = pid;
    id->parent = (pid_t)info.pbi_ppid;
    id->started = info.pbi_start_tvsec * UINT64_C(1000000) + info.pbi_start_tvusec;
    return id->started > 0;
}

static bool live_peer(audit_token_t *token) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    return proc_pidpath_audittoken(token, path, sizeof(path)) > 0;
}

static bool ancestry(pid_t pid, pid_t root, uint64_t started) {
    identity chain[64];
    for (size_t i = 0; i < sizeof(chain)/sizeof(chain[0]); ++i) {
        if (!current(pid, &chain[i])) return false;
        if (pid != root) {
            pid = chain[i].parent;
            continue;
        }
        if (chain[i].started != started) return false;
        // 再次确认每条父子关系和各进程实例，拒绝查询期间退出、换父或号段复用。
        for (size_t j = 0; j <= i; ++j) {
            identity actual;
            if (!current(chain[j].pid, &actual) || actual.started != chain[j].started ||
                actual.parent != chain[j].parent) return false;
        }
        return true;
    }
    return false;
}

static bool belongs(int fd, pid_t root, uint64_t started) {
    audit_token_t token;
    socklen_t len = sizeof(token);
    if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) != 0
        || len != sizeof(token) || !live_peer(&token)) return false;
    pid_t pid = audit_token_to_pid(token);
    return ancestry(pid, root, started) && live_peer(&token);
}

int main(int argc, char **argv) {
    uint64_t pid, fd, started;
    if (argc == 3 && strcmp(argv[1], "start") == 0 && number(argv[2], &pid) && pid <= INT_MAX) {
        identity id;
        if (!current((pid_t)pid, &id)) return 1;
        printf("%" PRIu64 "\n", id.started);
        return 0;
    }
    if (argc == 5 && strcmp(argv[1], "ancestor") == 0 && number(argv[2], &fd) && fd <= INT_MAX
        && number(argv[3], &pid) && pid <= INT_MAX && number(argv[4], &started))
        return ancestry((pid_t)fd, (pid_t)pid, started) ? 0 : 1;
    if (argc == 5 && strcmp(argv[1], "match") == 0 && number(argv[2], &fd) && fd <= INT_MAX
        && number(argv[3], &pid) && pid <= INT_MAX && number(argv[4], &started))
        return belongs((int)fd, (pid_t)pid, started) ? 0 : 1;
    return 2;
}
