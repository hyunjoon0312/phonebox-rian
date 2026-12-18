#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

// A single click-through HUD for master volume changes made from PhoneBox.
// AppKit owns every UI object on the main thread, including the dismissal timer.
@interface PBVolumeHUD : NSPanel
@property(nonatomic, strong) NSImageView *speaker;
@property(nonatomic, strong) NSTextField *outputName;
@property(nonatomic, strong) CALayer *fill;
@property(nonatomic) BOOL fading;
@property(nonatomic) CFTimeInterval updatedAt;
@end

@implementation PBVolumeHUD
- (instancetype)init {
    NSRect rect = NSMakeRect(0, 0, 292, 63);
    self = [super initWithContentRect:rect styleMask:NSWindowStyleMaskNonactivatingPanel
                             backing:NSBackingStoreBuffered defer:NO];
    if (!self) return nil;
    self.opaque = NO;
    self.backgroundColor = NSColor.clearColor;
    self.ignoresMouseEvents = YES;
    self.hidesOnDeactivate = NO;
    self.animationBehavior = NSWindowAnimationBehaviorNone;
    self.level = NSStatusWindowLevel;
    self.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
        NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle |
        NSWindowCollectionBehaviorTransient;

    NSView *content = [[NSView alloc] initWithFrame:rect];
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 260000
    if (@available(macOS 26.0, *)) {
        NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:rect];
        glass.style = NSGlassEffectViewStyleClear;
        glass.cornerRadius = 23;
        // Clear glass preserves the colours behind the window. Shade the title
        // more than the scale so white text stays legible over a light desktop.
        content.wantsLayer = YES;
        CAGradientLayer *shade = [CAGradientLayer layer];
        shade.frame = content.bounds;
        shade.cornerRadius = glass.cornerRadius;
        shade.cornerCurve = kCACornerCurveContinuous;
        shade.locations = @[@0.30, @0.67];
        shade.colors = @[(id)[NSColor colorWithWhite:0 alpha:0.36].CGColor,
                         (id)[NSColor colorWithWhite:0 alpha:0.59].CGColor];
        [content.layer addSublayer:shade];
        glass.contentView = content;
        self.contentView = glass;
    } else
#endif
    {
        NSVisualEffectView *glass = [[NSVisualEffectView alloc] initWithFrame:rect];
        glass.material = NSVisualEffectMaterialHUDWindow;
        glass.blendingMode = NSVisualEffectBlendingModeBehindWindow;
        glass.state = NSVisualEffectStateActive;
        glass.wantsLayer = YES;
        glass.layer.cornerRadius = 23;
        glass.layer.masksToBounds = YES;
        glass.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.2].CGColor;
        glass.layer.borderWidth = 0.75;
        [glass addSubview:content];
        self.contentView = glass;
    }

    NSShadow *contrast = [[NSShadow alloc] init];
    contrast.shadowOffset = NSMakeSize(0, -0.5);
    contrast.shadowColor = [NSColor colorWithWhite:0 alpha:0.42];
    contrast.shadowBlurRadius = 2;
    _outputName = [NSTextField labelWithString:@""];
    _outputName.frame = NSMakeRect(16, 35, 260, 18);
    _outputName.font = [NSFont systemFontOfSize:12.5 weight:NSFontWeightSemibold];
    _outputName.shadow = contrast;
    _outputName.textColor = NSColor.whiteColor;
    _outputName.maximumNumberOfLines = 1;
    _outputName.lineBreakMode = NSLineBreakByTruncatingMiddle;
    [content addSubview:_outputName];

    _speaker = [[NSImageView alloc] initWithFrame:NSMakeRect(12, 12, 16, 18)];
    NSImageView *loud = [[NSImageView alloc] initWithFrame:NSMakeRect(256, 12, 22, 18)];
    loud.image = [NSImage imageWithSystemSymbolName:@"speaker.wave.3.fill" accessibilityDescription:nil];
    for (NSImageView *icon in @[_speaker, loud]) {
        icon.shadow = contrast;
        icon.contentTintColor = NSColor.whiteColor;
        icon.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:12 weight:NSFontWeightMedium];
        [content addSubview:icon];
    }

    NSView *track = [[NSView alloc] initWithFrame:NSMakeRect(31, 20, 222, 4)];
    track.wantsLayer = YES;
    track.layer.backgroundColor = [NSColor colorWithWhite:1 alpha:0.26].CGColor;
    track.layer.cornerRadius = 2;
    track.layer.masksToBounds = YES;
    _fill = [CALayer layer];
    _fill.backgroundColor = NSColor.whiteColor.CGColor;
    _fill.cornerRadius = 2;
    _fill.anchorPoint = CGPointZero;
    [track.layer addSublayer:_fill];
    [content addSubview:track];
    return self;
}

- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }

- (void)fadeTo:(CGFloat)alpha duration:(NSTimeInterval)duration {
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 0 : duration;
        context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        self.animator.alphaValue = alpha;
    } completionHandler:^{
        if (alpha == 0 && self.fading) [self orderOut:nil];
    }];
}

- (void)dismissVolume {
    self.fading = YES;
    [self fadeTo:0 duration:0.17];
}

- (void)showLevel:(int)level muted:(BOOL)muted output:(NSString *)output {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(dismissVolume) object:nil];
    self.speaker.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:muted ? 13 : 12
                                                                                      weight:muted ? NSFontWeightBold : NSFontWeightMedium];
    self.speaker.image = [NSImage imageWithSystemSymbolName:muted ? @"speaker.slash.fill" : @"speaker.fill"
                                   accessibilityDescription:nil];
    NSString *value = muted ? @"—" : [NSString stringWithFormat:@"%d%%", level];
    BOOL sameOutput = [self.outputName.stringValue isEqualToString:output];
    self.outputName.stringValue = output.length ? output : value;
    self.outputName.accessibilityValueDescription = value;

    // Ease individual button steps. Continuous input follows the finger immediately.
    CFTimeInterval now = CACurrentMediaTime();
    BOOL step = self.visible && !self.fading && sameOutput && !muted && !self.fill.hidden &&
        now - self.updatedAt > 0.12 && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    self.updatedAt = now;
    CGFloat width = self.fill.superlayer.bounds.size.width * level / 100.0;
    CGFloat oldWidth = (self.fill.presentationLayer ?: self.fill).bounds.size.width;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [self.fill removeAnimationForKey:@"level"];
    self.fill.bounds = CGRectMake(0, 0, width, 4);
    self.fill.hidden = muted;
    if (step && oldWidth != width) {
        CABasicAnimation *change = [CABasicAnimation animationWithKeyPath:@"bounds.size.width"];
        change.fromValue = @(oldWidth);
        change.toValue = @(width);
        change.duration = 0.09;
        change.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
        [self.fill addAnimation:change forKey:@"level"];
    }
    [CATransaction commit];

    if (!self.visible || self.fading) {
        self.fading = NO;
        if (!self.visible) {
            NSScreen *screen = NSScreen.mainScreen ?: NSScreen.screens.firstObject;
            if (!screen) return;
            NSRect frame = screen.visibleFrame;
            [self setFrameOrigin:NSMakePoint(round(NSMidX(frame) - NSWidth(self.frame) / 2),
                                             NSMaxY(frame) - NSHeight(self.frame) - 12)];
            self.alphaValue = 0;
            [self orderFrontRegardless];
        }
        [self fadeTo:1 duration:0.10];
    }
    [self performSelector:@selector(dismissVolume) withObject:nil afterDelay:1.05
                  inModes:@[NSRunLoopCommonModes]];
}
@end

void phonebox_volume_hud(int level, int muted, const char *outputName) {
    // The marshalled UTF-8 pointer expires when this function returns.
    NSString *output = outputName ? [[NSString alloc] initWithUTF8String:outputName] : nil;
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
            if (!session || [session[@"CGSSessionScreenIsLocked"] boolValue] ||
                ![session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue]) return;
            static PBVolumeHUD *panel;
            if (!panel) panel = [[PBVolumeHUD alloc] init];
            [panel showLevel:MAX(0, MIN(100, level)) muted:muted != 0 output:output];
        }
    });
}
