use block2::RcBlock;
use objc2_foundation::{NSArray, NSDefaultRunLoopMode, NSRunLoop};

pub(super) fn schedule_menu_rebuild(
    run_loop: &NSRunLoop,
    rebuild: impl Fn() + Send + Sync + 'static,
) {
    // Dropping the previous native menu cancels its tracking. Status updates can arrive inside
    // the nested tracking loop, so replace the menu once the ordinary event loop resumes.
    // SAFETY: Foundation copies the block, whose captures are Send + Sync.
    unsafe {
        let modes = NSArray::from_slice(&[NSDefaultRunLoopMode]);
        run_loop.performInModes_block(&modes, &RcBlock::new(rebuild));
    }
    run_loop.getCFRunLoop().wake_up();
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::NSEventTrackingRunLoopMode;
    use objc2_foundation::{NSDate, NSTimer};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    #[test]
    fn replacing_the_menu_waits_until_appkit_finishes_tracking() {
        let run_loop = NSRunLoop::currentRunLoop();
        let rebuilt = Arc::new(AtomicBool::new(false));
        let observed = rebuilt.clone();
        schedule_menu_rebuild(&run_loop, move || observed.store(true, Ordering::SeqCst));

        // Give both modes a real input source without opening an application or displaying a menu.
        let tick = RcBlock::new(|_: std::ptr::NonNull<NSTimer>| {});
        let timer = unsafe { NSTimer::timerWithTimeInterval_repeats_block(0.001, true, &tick) };
        let (tracking, normal) = unsafe { (NSEventTrackingRunLoopMode, NSDefaultRunLoopMode) };
        // SAFETY: this test owns the timer and runs both modes on this thread.
        unsafe {
            run_loop.addTimer_forMode(&timer, tracking);
            run_loop.addTimer_forMode(&timer, normal);
        }
        assert!(run_loop.runMode_beforeDate(tracking, &NSDate::dateWithTimeIntervalSinceNow(0.1)));
        assert!(!rebuilt.load(Ordering::SeqCst), "replacing a menu during tracking dismisses it");
        assert!(run_loop.runMode_beforeDate(normal, &NSDate::dateWithTimeIntervalSinceNow(0.1)));
        timer.invalidate();
        assert!(rebuilt.load(Ordering::SeqCst), "the menu refresh is applied after tracking ends");
    }
}
