use strict; use warnings; use File::Spec; use File::Temp qw(tempfile); use Cwd qw(realpath);
my ($handle, $name) = tempfile('probeXXXXXX', TMPDIR => 1);
print "ROW | File::Temp | ", File::Spec->tmpdir, " | ", (-e $name ? 'yes' : 'NO'), " | ", realpath($name), " | \n";
