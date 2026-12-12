#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <ApplicationServices/ApplicationServices.h>

static pid_t front_pid(void) {
    ProcessSerialNumber front = {0,0};
    pid_t pid = 0;
    if (GetFrontProcess(&front) == noErr) GetProcessPID(&front, &pid);
    return pid;
}

/* Called in the live adapter: no per-selection open/AppleScript process. */
int phonebox_activate_orca(void) {
    @autoreleasepool {
        NSArray<NSRunningApplication *> *apps =
            [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.stablyai.orca"];
        for (NSRunningApplication *app in apps) {
            if (app.processIdentifier == front_pid()) return 1;
            ProcessSerialNumber target = {0,0};
            // These SDK APIs avoid LaunchServices' reopen/registration round trip.
            // Only the user's explicit session selection reaches this function.
            if (GetProcessForPID(app.processIdentifier, &target) == noErr &&
                    SetFrontProcessWithOptions(&target,
                        kSetFrontProcessFrontWindowOnly | kSetFrontProcessCausedByUser) == noErr) return 1;
            // Compatibility fallback; no child `open` process or Orca relaunch.
            NSURL *url = app.bundleURL;
            if (url && LSOpenCFURLRef((__bridge CFURLRef)url, NULL) == noErr) return 1;
        }
        return 0;
    }
}

int phonebox_orca_is_frontmost(void) {
    @autoreleasepool {
        pid_t pid = front_pid();
        for (NSRunningApplication *app in
                [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.stablyai.orca"]) {
            if (app.processIdentifier == pid) return 1;
        }
        return 0;
    }
}
